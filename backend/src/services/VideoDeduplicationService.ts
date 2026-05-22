/**
 * Deduplicazione robusta dei video. Tre layer di matching in cascata:
 *   1. fingerprint (SHA-256 bytes)            -> stesso file identico
 *   2. audioFingerprint (audio sec 10+ hash)  -> stesso parlato/musica anche con intro/finale diversi
 *   3. faceSignature (centroidi facciali)     -> stessa/e persona/e anche con bytes completamente diversi
 *
 * Il layer 1 e' calcolato in VideoService (esistente).
 * Layer 2 e 3 sono qui.
 */
import crypto from "crypto";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import prisma from "../prisma.js";
import { computeVideoFaceCentroids, euclideanDistance } from "./FaceRecognitionService.js";

// Configurazione
const AUDIO_SKIP_SECONDS = 10;          // salta i primi N secondi (dove differiscono gli intro)
const AUDIO_TAIL_SECONDS = 10;          // estrae gli ultimi N secondi (CTA/finale spesso identici)
const FACE_MATCH_DISTANCE = 0.45;       // sotto questa soglia 2 centroidi = stessa persona
const FACE_CONFIDENCE_FLOOR = 0.55;     // sotto: niente suggerimento. Sopra: chiedi conferma utente.

export type MatchSource =
  | "fingerprint"
  | "audioFingerprint"
  | "audioFingerprintTail"
  | "faceSignature"
  | "none";

export interface DuplicateMatch {
  videoId: string;
  videoName: string;
  source: MatchSource;
  confidence: number;     // 0..1 (per fingerprint/audio = 1.0; per face = computed)
}

/**
 * Estrae un segmento audio mono 16kHz PCM dal video e lo hasha (SHA-256).
 * Output deterministico indipendente da bitrate/codec del file originale.
 *
 * ffmpegArgs: argomenti che definiscono il segmento (-ss, -t, -sseof, ecc.)
 */
async function extractAndHashAudio(videoBuffer: Buffer, ffmpegSegmentArgs: string[]): Promise<string | null> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-fp-"));
  try {
    const videoPath = path.join(tmpDir, "video.mp4");
    const audioPath = path.join(tmpDir, "audio.pcm");
    fs.writeFileSync(videoPath, videoBuffer);
    await new Promise<void>((resolve, reject) => {
      const p = spawn("ffmpeg", [
        ...ffmpegSegmentArgs,
        "-i", videoPath,
        "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le",
        "-y", audioPath,
      ], { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      p.stderr.on("data", (d) => { stderr += d.toString(); });
      p.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg audio extraction failed (code ${code}): ${stderr.slice(-200)}`));
      });
    });
    if (!fs.existsSync(audioPath)) return null;
    const audioBuffer = fs.readFileSync(audioPath);
    if (audioBuffer.length === 0) return null;
    return crypto.createHash("sha256").update(audioBuffer).digest("hex");
  } catch (e) {
    console.warn("audio extract failed:", e instanceof Error ? e.message : e);
    return null;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Audio dal secondo 10 in poi. Cattura "stesso parlato/musica" quando l'intro differisce.
 */
export async function computeAudioFingerprint(videoBuffer: Buffer): Promise<string | null> {
  return extractAndHashAudio(videoBuffer, ["-ss", String(AUDIO_SKIP_SECONDS)]);
}

/**
 * Audio degli ULTIMI 10 secondi. Cattura "stesso CTA/finale" anche quando il
 * resto del file differisce. Usa -sseof (seek from end-of-file).
 */
export async function computeAudioFingerprintTail(videoBuffer: Buffer): Promise<string | null> {
  return extractAndHashAudio(videoBuffer, ["-sseof", `-${AUDIO_TAIL_SECONDS}`]);
}

/**
 * Cerca un duplicato di un video in libreria usando tutti e 3 i layer.
 *
 * Input:
 *   - byteFingerprint: SHA-256 bytes (per layer 1)
 *   - videoBuffer: necessario per calcolare audio + face signature (layer 2 e 3)
 *
 * Output:
 *   - DuplicateMatch se confidence >= FACE_LOW_CONFIDENCE
 *   - null altrimenti
 *
 * Quando il caller riceve un match con confidence < FACE_HIGH_CONFIDENCE deve
 * chiedere conferma all'utente prima di linkare.
 */
export async function findDuplicateVideo(
  byteFingerprint: string,
  videoBuffer: Buffer
): Promise<DuplicateMatch | null> {
  // LAYER 1: byte fingerprint -> match certo
  const byByte = await prisma.video.findUnique({ where: { fingerprint: byteFingerprint } });
  if (byByte) {
    return { videoId: byByte.id, videoName: byByte.name, source: "fingerprint", confidence: 1.0 };
  }

  // LAYER 2: audio fingerprint (dal sec 10)
  const audioFp = await computeAudioFingerprint(videoBuffer);
  if (audioFp) {
    const byAudio = await prisma.video.findUnique({ where: { audioFingerprint: audioFp } });
    if (byAudio) {
      return { videoId: byAudio.id, videoName: byAudio.name, source: "audioFingerprint", confidence: 0.98 };
    }
  }

  // LAYER 3: audio fingerprint TAIL (ultimi 10 sec) — CTA/finale spesso identico
  const audioFpTail = await computeAudioFingerprintTail(videoBuffer);
  if (audioFpTail) {
    const byAudioTail = await prisma.video.findUnique({ where: { audioFingerprintTail: audioFpTail } });
    if (byAudioTail) {
      return { videoId: byAudioTail.id, videoName: byAudioTail.name, source: "audioFingerprintTail", confidence: 0.95 };
    }
  }

  // LAYER 4: face signature (centroidi cluster facciali)
  let face: { centroids: number[][]; count: number; durationSec: number };
  try {
    face = await computeVideoFaceCentroids(videoBuffer);
  } catch (e) {
    console.warn("computeVideoFaceCentroids failed:", e instanceof Error ? e.message : e);
    return null;
  }
  if (face.count === 0) return null;

  // Candidati: Video con faceCount uguale.
  const candidates = await prisma.video.findMany({
    where: { faceCount: face.count },
    select: { id: true, name: true, faceSignature: true, faceSignatures: true, duration: true },
  });

  let best: { videoId: string; videoName: string; confidence: number } | null = null;
  for (const cand of candidates) {
    const candCentroids: number[][] = Array.isArray(cand.faceSignatures)
      ? (cand.faceSignatures as unknown as number[][])
      : (cand.faceSignature && cand.faceSignature.length > 0 ? [cand.faceSignature] : []);
    if (candCentroids.length !== face.count) continue;

    let totalScore = 0;
    let matched = 0;
    for (const c1 of face.centroids) {
      let bestDist = Infinity;
      for (const c2 of candCentroids) {
        const d = euclideanDistance(c1, c2);
        if (d < bestDist) bestDist = d;
      }
      if (bestDist < FACE_MATCH_DISTANCE) {
        matched += 1;
        totalScore += 1 - (bestDist / FACE_MATCH_DISTANCE);
      }
    }
    if (matched < face.count) continue;

    const avgConfidence = totalScore / face.count;
    if (!best || avgConfidence > best.confidence) {
      best = { videoId: cand.id, videoName: cand.name, confidence: avgConfidence };
    }
  }

  if (best && best.confidence >= FACE_CONFIDENCE_FLOOR) {
    return { ...best, source: "faceSignature" };
  }
  return null;
}

/**
 * Calcola TUTTE le signature di un video (audio + face) — usato sia all'import
 * che dallo script di backfill.
 */
export async function computeAllSignatures(
  videoBuffer: Buffer
): Promise<{
  audioFingerprint: string | null;
  audioFingerprintTail: string | null;
  faceSignature: number[];
  faceSignatures: number[][];
  faceCount: number;
  durationSec: number;
}> {
  const [audioFingerprint, audioFingerprintTail] = await Promise.all([
    computeAudioFingerprint(videoBuffer),
    computeAudioFingerprintTail(videoBuffer),
  ]);
  let face = { centroids: [] as number[][], count: 0, durationSec: 0 };
  try {
    face = await computeVideoFaceCentroids(videoBuffer);
  } catch (e) {
    console.warn("computeAllSignatures: face skipped:", e instanceof Error ? e.message : e);
  }
  return {
    audioFingerprint,
    audioFingerprintTail,
    faceSignature: face.centroids[0] || [],
    faceSignatures: face.centroids,
    faceCount: face.count,
    durationSec: Math.round(face.durationSec),
  };
}
