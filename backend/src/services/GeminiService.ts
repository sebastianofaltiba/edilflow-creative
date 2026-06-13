import { GoogleGenerativeAI } from "@google/generative-ai";
import { GoogleAIFileManager, FileState } from "@google/generative-ai/server";
import prisma from "../prisma.js";
import { getFileAsBase64 } from "./VideoService.js";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
const fileManager = new GoogleAIFileManager(process.env.GEMINI_API_KEY || "");

// ---- Semaforo per serializzare le chiamate Gemini ----
// Evita di tenere più video base64 in memoria contemporaneamente (OOM).
let geminiQueue: Promise<unknown> = Promise.resolve();
function runOnGeminiQueue<T>(task: () => Promise<T>): Promise<T> {
  const next = geminiQueue.then(task, task);
  geminiQueue = next.catch(() => undefined);
  return next;
}

// ---- Retry con backoff esponenziale su errori transienti ----
// Copre: status HTTP 5xx/429 + errori di rete (fetch failed, ECONNRESET, ETIMEDOUT, socket errors)
const RETRY_DELAYS_MS = [5000, 15000, 45000];
function isTransientError(err: any): boolean {
  const status: number | undefined = err?.status;
  if (status === 503 || status === 429 || status === 502 || status === 504 || status === 500) return true;
  // Errori di rete a basso livello
  const msg = String(err?.message || "");
  if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("ECONNRESET") ||
      msg.includes("ETIMEDOUT") || msg.includes("socket hang up") || msg.includes("ENOTFOUND")) return true;
  const code = err?.code || err?.cause?.code;
  if (code === "ECONNRESET" || code === "ETIMEDOUT" || code === "ENOTFOUND" ||
      code === "UND_ERR_SOCKET" || code === "UND_ERR_CONNECT_TIMEOUT") return true;
  return false;
}
async function callWithRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const lastAttempt = attempt === RETRY_DELAYS_MS.length;
      if (!isTransientError(err) || lastAttempt) throw err;
      const wait = RETRY_DELAYS_MS[attempt];
      const reason = err?.status || err?.code || err?.message?.slice(0, 50) || "unknown";
      console.log(`⏳ ${label} (${reason}) — retry ${attempt + 1}/${RETRY_DELAYS_MS.length} in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastError;
}

interface KnownActor {
  id: string;
  name: string;
  gender?: string | null;
  region?: string | null;
  physicalDescription?: string | null;
  photoUrl?: string | null; // MinIO key (storage path)
}

interface AnalysisResult {
  description: string;
  spokenCopy: string;
  hook: string;
  body: string;
  cta: string;
  candidateAnalysis?: Array<{
    tempId: string;
    gender?: "M" | "F" | "?";
    region?: "Nord" | "Centro" | "Sud" | null;
    suggestedName?: string;
  }>;
  usp: string;
  usps?: string[];
  uspReason?: string;
  seasonality: string[];
  seasonalityReason?: string;
  duration: number;
}

export interface CandidatePhoto {
  tempId: string;
  photoBuffer: Buffer;
  mimeType: string;
}

interface UspWithExamples {
  label: string;
  description: string;
  examples?: Array<{ title: string; description: string }>; // few-shot
}

async function analyzeVideo(
  videoUrl: string,
  uspOptions: UspWithExamples[],
  candidatePhotos: CandidatePhoto[] = [],
  partialData?: { usp?: string }
): Promise<AnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY not configured");
  }

  const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash-lite" });

  // Lista USP con esempi (few-shot in-context learning)
  const uspLabels = uspOptions.map((u) => {
    let block = `- ${u.label}: ${u.description}`;
    if (u.examples && u.examples.length > 0) {
      block += `\n  Esempi recenti già classificati come "${u.label}":`;
      for (const ex of u.examples) {
        block += `\n    • ${ex.title}: ${ex.description.slice(0, 150)}`;
      }
    }
    return block;
  }).join("\n");
  const needUsp = !partialData?.usp;

  // Sezione candidati: per ogni candidato Gemini riceve la foto e ne deve indicare gender + region
  const candidatesSection = candidatePhotos.length > 0
    ? `\nATTORI GIÀ IDENTIFICATI (face recognition ha trovato ${candidatePhotos.length} persone nel video).
Ricevi qui sotto le foto in ordine. Per ognuna devi compilare un oggetto "candidateAnalysis" nel JSON con:
  - tempId: l'id che ti passo per ogni foto (usa esattamente quello)
  - gender: "M" | "F" | "?" basandoti sul viso
  - region: "Nord" | "Centro" | "Sud" o null. Devi essere CONSERVATIVO: metti la regione SOLO se senti un accento o cadenza chiaramente identificabile (es. "ah" aperto = Centro/Sud, doppie raddoppiate = Sud, vocali strette = Nord). Se l'attore parla poco, ha pronuncia neutra/standard, o non parla affatto → null. MEGLIO null che sbagliato.
  - suggestedName: nome se è chiaramente riconoscibile (es. il video lo nomina) oppure descrizione breve come "Uomo giovane con occhiali". 2-3 parole max.

I tempId che devi usare, in ordine:
${candidatePhotos.map((c, i) => `  Foto ${i + 1}: tempId = "${c.tempId}"`).join("\n")}

NON aggiungere altri attori oltre a questi. La lista è chiusa.
`
    : "";

  const prompt = `Analizza questo video pubblicitario italiano e rispondi SOLO in JSON (nessun testo aggiuntivo).

{
  "description": "Descrizione MOLTO DETTAGLIATA come se la descrivessi a un non vedente. Deve includere: SCENA (ambiente, luce, ora del giorno, indoor/outdoor, oggetti rilevanti); PERSONAGGI (chi fa cosa, posizione, body language, azioni); INQUADRATURE (medium/close/wide, fissa/mobile, angoli, montaggio); STILE (cinematografico, social, documentaristico, handheld...); NARRATIVA (l'arco: hook → problema → soluzione → CTA). Almeno 5-10 righe ben strutturate.",
  "spokenCopy": "Trascrizione PULITA di tutto ciò che viene detto nel video. Senza 'ehm', senza ripetizioni inutili, senza speaker tags. Solo il messaggio leggibile. Se non c'è parlato, stringa vuota.",
  "hook": "La FRASE/SCRITTA di apertura del video (primi 3-5 secondi). Quello che cattura l'attenzione. Una frase.",
  "body": "Il CORPO del messaggio, la parte centrale che spiega il valore. 2-4 righe.",
  "cta": "La CALL-TO-ACTION finale: cosa viene chiesto allo spettatore di fare. Frase breve.",
  ${candidatePhotos.length > 0 ? `"candidateAnalysis": [
    { "tempId": "...", "gender": "M|F|?", "region": "Nord|Centro|Sud|null", "suggestedName": "..." }
  ],
  ` : ""}"usps": ${needUsp ? '["LABEL_1", "LABEL_2"]' : JSON.stringify(partialData!.usp ? [partialData!.usp] : [])},
  "uspReason": "Spiegazione (1-2 frasi) del perché hai scelto queste USP",
  "seasonality": ["winter", "spring", "summer", "fall"],
  "seasonalityReason": "Spiegazione (1-2 frasi) del perché hai scelto/escluso queste stagioni",
  "duration": 45
}
${candidatesSection}
${needUsp ? `LISTA USP DISPONIBILI (scegli SOLO la label, senza descrizione). Per ogni USP sono mostrati esempi recenti già classificati così — usali come riferimento:
${uspLabels}

` : ''}Importante:
- USP: ${needUsp ? `il campo "usps" è un ARRAY di label esatte (es: ["Risparmio economico", "Produzione"]). Seleziona TUTTE le USP applicabili al video, anche più di una se il video copre più argomenti. NIENTE descrizione, NIENTE due punti, NIENTE testo aggiuntivo nelle label. La motivazione va separatamente in "uspReason". Confronta il video con gli ESEMPI RECENTI di ogni USP per scegliere le più simili.` : `usa esattamente ${JSON.stringify(partialData!.usp ? [partialData!.usp] : [])}`}
- description: SCRIVI SCRIVI SCRIVI. Non sintetizzare. Deve essere usata per analisi marketing e generazione AI di nuovi video — quindi più dettaglio = meglio. NIENTE descrizione fisica degli attori (cambia tra video).
- spokenCopy: VERAMENTE pulito. Niente "ehm". Niente "cioè, voglio dire". Niente ripetizioni inutili.
- hook/body/cta: estrai dal flusso del video. Se il video non ha CTA esplicita, ipotizza dalla narrativa (es. "Compila il modulo" se appare nel testo a schermo).

REGOLE STAGIONALITÀ:
- Guarda l'ABBIGLIAMENTO degli attori e l'AMBIENTE, NON la luce del sole.
- Inverno: cappotti pesanti, sciarpe, guanti, neve, riscaldamento attivo, prodotti specifici da freddo
- Estate: t-shirt esposte, costumi, condizionatori, prodotti da caldo
- Primavera/Autunno: giacche leggere, felpe, temperature miti
- Maniche corte SEMPLICI = NON automaticamente estate (includi primavera+estate+autunno)
- Maniche lunghe SEMPLICI = NON automaticamente inverno (includi autunno+inverno+primavera)
- Se l'abbigliamento è generico/neutro e l'ambiente è interno non specifico, includi TUTTE e 4 le stagioni.
- In "seasonalityReason" SPIEGA SEMPRE perché hai incluso/escluso ogni stagione.

- Rispondi ESCLUSIVAMENTE con il JSON, senza markdown, senza blocchi di codice, senza prefissi/suffissi`;

  // Tutta la fase video pesante (download MinIO + upload Gemini) viene serializzata
  // dentro la coda Gemini per evitare OOM con multipli video grandi in parallelo.
  const { uploadedFileName, uploadedFileUri, uploadedMimeType } = await runOnGeminiQueue(async () => {
    const fetch = (await import("node-fetch")).default;
    const videoResponse = await fetch(videoUrl);
    if (!videoResponse.ok) {
      throw new Error(`Failed to fetch video: ${videoResponse.statusText}`);
    }
    let videoBuffer: Buffer | null = await videoResponse.buffer();

    const sizeMB = (videoBuffer.length / 1024 / 1024).toFixed(1);
    console.log(`📤 Uploading video to Gemini Files API (${sizeMB} MB)...`);
    const buf = videoBuffer;
    const uploadResult = await callWithRetry(
      () => fileManager.uploadFile(buf, {
        mimeType: "video/mp4",
        displayName: `video-${Date.now()}.mp4`,
      }),
      `Gemini uploadFile (${sizeMB}MB)`
    );
    videoBuffer = null;

    let fileStatus = uploadResult.file;
    let waitMs = 0;
    while (fileStatus.state === FileState.PROCESSING) {
      await new Promise((r) => setTimeout(r, 2000));
      waitMs += 2000;
      if (waitMs > 120_000) throw new Error("File processing timeout (>2min)");
      fileStatus = await fileManager.getFile(uploadResult.file.name);
    }
    if (fileStatus.state !== FileState.ACTIVE) {
      throw new Error(`Gemini file not ACTIVE (state: ${fileStatus.state})`);
    }
    console.log(`✓ Video uploaded to Gemini (${uploadResult.file.name}), waited ${waitMs}ms`);

    return {
      uploadedFileName: uploadResult.file.name,
      uploadedFileUri: uploadResult.file.uri,
      uploadedMimeType: uploadResult.file.mimeType,
    };
  });

  // Build parts: video file + foto dei candidati (inline) + prompt
  const parts: any[] = [
    { fileData: { mimeType: uploadedMimeType, fileUri: uploadedFileUri } },
  ];

  for (let i = 0; i < candidatePhotos.length; i++) {
    const c = candidatePhotos[i];
    parts.push({ text: `Foto ${i + 1} (tempId="${c.tempId}"):` });
    parts.push({ inlineData: { mimeType: c.mimeType, data: c.photoBuffer.toString("base64") } });
  }

  parts.push({ text: prompt });

  try {
    const response = await callWithRetry(
      () => runOnGeminiQueue(() =>
        model.generateContent({ contents: [{ role: "user", parts }] })
      ),
      "Gemini generateContent"
    );

    const responseText =
      response.response.candidates?.[0]?.content?.parts?.[0]?.text || "";

    const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/) || responseText.match(/(\{[\s\S]*\})/);
    const cleanJson = jsonMatch ? jsonMatch[1].trim() : responseText.trim();
    const analysis: AnalysisResult = JSON.parse(cleanJson);

    // Normalizza: supporta sia vecchio formato "usp" singolo che nuovo "usps" array
    if (analysis.usp && !analysis.usps) analysis.usps = [analysis.usp];
    if (!needUsp && partialData?.usp) analysis.usps = [partialData.usp];

    return analysis;
  } finally {
    // Pulizia: rimuovi il file da Google (best-effort, non bloccare se fallisce)
    fileManager.deleteFile(uploadedFileName).catch((e) =>
      console.warn(`⚠️  Could not delete Gemini file ${uploadedFileName}:`, e?.message)
    );
  }
}

async function updateVideoWithAnalysis(
  videoId: string,
  analysis: any
): Promise<void> {
  // updateMany con filtro su status=analyzing: se nel frattempo l'utente ha
  // completato manualmente il video (status='completed'), non sovrascrivere.
  await prisma.video.updateMany({
    where: { id: videoId, status: "analyzing" },
    data: {
      status: "pending_review",
      analysisData: analysis as any,
    },
  });
}

export { analyzeVideo, updateVideoWithAnalysis, AnalysisResult, KnownActor };
