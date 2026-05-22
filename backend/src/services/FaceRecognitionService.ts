// FaceRecognitionService — riconoscimento volti sui video con @vladmandic/face-api
//
// Pipeline:
// 1) Estrae frame dal video con ffmpeg (1 ogni 2s)
// 2) Per ogni frame rileva i volti e ne estrae l'embedding 128-dim
// 3) Clusterizza i volti del singolo video (stessa persona = stesso cluster)
// 4) Filtra cluster con presenza <10% dei frame (comparse brevi)
// 5) Per ogni cluster: cerca match nel DB attori. Se match → linka esistente,
//    altrimenti → crea nuovo attore con foto (frame migliore) e embedding.

// Polyfill per tfjs-node 4.x su Node 22+ — il modulo util è "non extensible"
// in ESM, quindi passiamo da createRequire per modificarlo.
import { createRequire as _cr } from "module";
const _utilNS: any = _cr(import.meta.url)("util");
if (!_utilNS.isNullOrUndefined) _utilNS.isNullOrUndefined = (v: any) => v == null;
if (!_utilNS.isNull) _utilNS.isNull = (v: any) => v === null;
if (!_utilNS.isUndefined) _utilNS.isUndefined = (v: any) => v === undefined;
if (!_utilNS.isNumber) _utilNS.isNumber = (v: any) => typeof v === "number";
if (!_utilNS.isString) _utilNS.isString = (v: any) => typeof v === "string";
if (!_utilNS.isBoolean) _utilNS.isBoolean = (v: any) => typeof v === "boolean";
if (!_utilNS.isArray) _utilNS.isArray = Array.isArray;
if (!_utilNS.isObject) _utilNS.isObject = (v: any) => v !== null && typeof v === "object";

import * as tf from "@tensorflow/tfjs-node";
import * as faceapi from "@vladmandic/face-api";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import os from "os";
import fetch from "node-fetch";
import prisma from "../prisma.js";
import { uploadActorPhotoDraft } from "./VideoService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_PATH = path.join(__dirname, "..", "..", "face-models");

// Parametri configurabili
export const FACE_MATCH_THRESHOLD = 0.45;       // soglia stessa persona
export const MIN_CLUSTER_PRESENCE = 0.03;       // 3% frame minimo
export const MIN_CLUSTER_FRAMES = 2;            // minimo ASSOLUTO di frame (≥0.66s con 3fps)
export const FRAMES_PER_SECOND = 3;             // 3 frame al secondo (1 ogni 0.33s) per catturare attori brevissimi

let modelsLoaded = false;
async function ensureModelsLoaded() {
  if (modelsLoaded) return;
  await tf.ready();
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
  modelsLoaded = true;
  console.log("✓ face-api models loaded");
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d.toString()));
    p.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}

function euclidean(a: number[] | Float32Array, b: number[] | Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s);
}

function meanVec(vectors: Float32Array[]): Float32Array {
  const dim = vectors[0].length;
  const result = new Float32Array(dim);
  for (const v of vectors) for (let i = 0; i < dim; i++) result[i] += v[i];
  for (let i = 0; i < dim; i++) result[i] /= vectors.length;
  return result;
}

interface FaceDetection {
  frameIdx: number;
  timestamp: number;
  descriptor: Float32Array;
  faceArea: number;           // larghezza × altezza del bbox
  frameBuffer: Buffer;        // l'immagine del frame
  box: { x: number; y: number; w: number; h: number };
}

interface Cluster {
  id: number;
  centroid: Float32Array;
  members: FaceDetection[];
}

/**
 * Un "candidato attore": cluster di volti riconosciuto nel video, NON ancora salvato nel DB.
 * Verrà persistito come attore solo al momento del confirm da parte dell'utente.
 */
export interface ActorCandidate {
  // Se matched con un attore esistente del DB, qui c'è il suo id (e la foto attuale).
  // Se è una persona NUOVA, actorId è null e si dovrà creare l'attore al confirm.
  actorId: string | null;
  matchDistance?: number;       // distanza con l'attore matched (se presente)
  isNew: boolean;

  // Dati del cluster
  embedding: number[];          // 128-dim — sarà salvato sul nuovo attore al confirm
  photoStorageUrl: string;      // path MinIO (drafts/ se nuovo, actors/ se matched)
  photoIsTempDraft: boolean;    // true se in drafts/, da spostare/eliminare al confirm

  // Statistiche presenza
  presencePercent: number;
  framesCount: number;
  timeRange: { start: number; end: number };

  // Suggerimenti che Gemini riempirà (gender/region/name suggerito)
  suggestedName?: string;
  suggestedGender?: "M" | "F" | "?";
  suggestedRegion?: "Nord" | "Centro" | "Sud" | null;
}

/**
 * Analizza il video e ritorna i CANDIDATI attori (cluster filtrati).
 * NON crea attori nel DB. Carica le foto crop come "draft" su MinIO.
 * Sarà il confirm endpoint a creare/aggiornare gli attori in modo definitivo.
 */
export async function detectActorCandidates(
  videoUrl: string,
  videoIdHint?: string
): Promise<ActorCandidate[]> {
  await ensureModelsLoaded();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-rec-"));
  try {
    // 1) Scarica video
    const videoPath = path.join(tmpDir, "video.mp4");
    const resp = await fetch(videoUrl);
    if (!resp.ok) throw new Error(`Video fetch failed: ${resp.status}`);
    const stream = fs.createWriteStream(videoPath);
    await new Promise<void>((res, rej) => {
      resp.body!.pipe(stream);
      stream.on("finish", () => res());
      stream.on("error", rej);
    });

    // 2) Estrai frame
    const framesDir = path.join(tmpDir, "frames");
    fs.mkdirSync(framesDir);
    await runFfmpeg([
      "-i", videoPath,
      "-vf", `fps=${FRAMES_PER_SECOND}`,
      "-q:v", "2",
      path.join(framesDir, "frame-%04d.jpg"),
    ]);
    const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg")).sort();
    console.log(`🎞  Face recognition: ${frames.length} frame estratti${videoIdHint ? ` (video ${videoIdHint})` : ""}`);

    // 3) Detect + embed per ogni frame
    const detections: FaceDetection[] = [];
    for (let i = 0; i < frames.length; i++) {
      const framePath = path.join(framesDir, frames[i]);
      const frameBuffer = fs.readFileSync(framePath);
      const tensor = tf.node.decodeImage(frameBuffer, 3) as tf.Tensor3D;
      try {
        const results = await faceapi
          .detectAllFaces(tensor as any)
          .withFaceLandmarks()
          .withFaceDescriptors();
        const timestamp = i / FRAMES_PER_SECOND;
        for (const r of results) {
          const b = r.detection.box;
          detections.push({
            frameIdx: i,
            timestamp,
            descriptor: r.descriptor,
            faceArea: b.width * b.height,
            frameBuffer,
            box: { x: b.x, y: b.y, w: b.width, h: b.height },
          });
        }
      } finally {
        tensor.dispose();
      }
    }
    console.log(`🔍 Face recognition: ${detections.length} volti rilevati`);

    // 4) Clustering greedy
    const clusters: Cluster[] = [];
    for (const det of detections) {
      let best: { c: Cluster; d: number } | null = null;
      for (const c of clusters) {
        const d = euclidean(det.descriptor, c.centroid);
        if (d < FACE_MATCH_THRESHOLD && (!best || d < best.d)) best = { c, d };
      }
      if (best) {
        best.c.members.push(det);
        best.c.centroid = meanVec(best.c.members.map((m) => m.descriptor));
      } else {
        clusters.push({ id: clusters.length + 1, centroid: det.descriptor, members: [det] });
      }
    }

    // 5) Filtra comparse brevi: serve sia 10% di presenza CHE minimo 3 frame
    const totalFrames = Math.max(frames.length, 1);
    const minByPercent = Math.ceil(totalFrames * MIN_CLUSTER_PRESENCE);
    const minPresence = Math.max(MIN_CLUSTER_FRAMES, minByPercent);
    const validClusters = clusters.filter((c) => c.members.length >= minPresence);
    console.log(`👥 Face recognition: ${validClusters.length} candidati validi (${clusters.length - validClusters.length} comparse scartate, soglia ≥${minPresence} frame)`);

    // 6) Match contro DB attori esistenti — SOLO lookup, niente create
    const dbActors = await prisma.actor.findMany({
      where: { faceEmbedding: { isEmpty: false } },
    });
    console.log(`📂 Face recognition: ${dbActors.length} attori nel DB con embedding`);

    const candidates: ActorCandidate[] = [];
    const matchedDbIds = new Set<string>();

    for (const cluster of validClusters) {
      const presencePercent = (cluster.members.length / totalFrames) * 100;
      const timestamps = cluster.members.map((m) => m.timestamp);
      const timeRange = { start: Math.min(...timestamps), end: Math.max(...timestamps) };

      // Cerca match più vicino nel DB (escludendo attori già matchati in questo video)
      let bestMatch: { actor: typeof dbActors[number]; distance: number } | null = null;
      for (const a of dbActors) {
        if (matchedDbIds.has(a.id)) continue;
        if (a.faceEmbedding.length === 0) continue;
        const d = euclidean(cluster.centroid, a.faceEmbedding as unknown as number[]);
        if (!bestMatch || d < bestMatch.distance) bestMatch = { actor: a, distance: d };
      }

      // Estrai il crop del frame migliore per il preview
      const bestDet = cluster.members.reduce((a, b) => (a.faceArea > b.faceArea ? a : b));
      const photoBuf = await cropFaceFromFrame(bestDet);

      if (bestMatch && bestMatch.distance < FACE_MATCH_THRESHOLD) {
        // Match con attore esistente del DB
        matchedDbIds.add(bestMatch.actor.id);
        candidates.push({
          actorId: bestMatch.actor.id,
          matchDistance: bestMatch.distance,
          isNew: false,
          embedding: Array.from(cluster.centroid),
          photoStorageUrl: bestMatch.actor.photoUrl || "",  // usa la foto già nel DB
          photoIsTempDraft: false,
          presencePercent: Math.round(presencePercent),
          framesCount: cluster.members.length,
          timeRange,
        });
        continue;
      }

      // Nuovo candidato: upload del crop in drafts/ (non in actors/)
      const draftKey = await uploadActorPhotoDraft(photoBuf, "image/jpeg");
      candidates.push({
        actorId: null,
        isNew: true,
        embedding: Array.from(cluster.centroid),
        photoStorageUrl: draftKey,
        photoIsTempDraft: true,
        presencePercent: Math.round(presencePercent),
        framesCount: cluster.members.length,
        timeRange,
      });
    }

    console.log(`✓ Face recognition: ${candidates.length} candidati (${candidates.filter(c => !c.isNew).length} match DB, ${candidates.filter(c => c.isNew).length} nuovi)`);
    return candidates;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Ritaglia il viso dal frame con un margine intorno e produce un JPEG.
 */
async function cropFaceFromFrame(det: FaceDetection): Promise<Buffer> {
  await ensureModelsLoaded();
  const tensor = tf.node.decodeImage(det.frameBuffer, 3) as tf.Tensor3D;
  try {
    const [H, W] = [tensor.shape[0], tensor.shape[1]];
    const { x, y, w, h } = det.box;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const side = Math.max(w, h) * 1.6; // 60% di margine totale
    const s = Math.min(side, W, H);
    const sx = Math.max(0, Math.min(W - s, cx - s / 2));
    const sy = Math.max(0, Math.min(H - s, cy - s / 2));
    // Slice 3D: [y, x, channel]
    const cropped = tf.slice(tensor, [Math.round(sy), Math.round(sx), 0], [Math.round(s), Math.round(s), 3]);
    try {
      const jpg = await tf.node.encodeJpeg(cropped, "rgb", 90);
      return Buffer.from(jpg);
    } finally {
      cropped.dispose();
    }
  } finally {
    tensor.dispose();
  }
}

/**
 * Versione "pure" della pipeline face recognition: estrae solo i CENTROIDI
 * dei cluster facciali (no upload, no DB match). Usata per la deduplicazione
 * video: due video con stessi attori e stesso numero di persone sono molto
 * probabilmente la stessa creative (anche con bytes diversi).
 *
 * Restituisce centroidi ordinati per numero di frame (cluster piu' rappresentato
 * per primo) e il count totale di cluster validi.
 */
export async function computeVideoFaceCentroids(
  videoBuffer: Buffer
): Promise<{ centroids: number[][]; count: number; durationSec: number }> {
  await ensureModelsLoaded();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-sig-"));
  try {
    const videoPath = path.join(tmpDir, "video.mp4");
    fs.writeFileSync(videoPath, videoBuffer);

    // Estrai frame
    const framesDir = path.join(tmpDir, "frames");
    fs.mkdirSync(framesDir);
    await runFfmpeg([
      "-i", videoPath,
      "-vf", `fps=${FRAMES_PER_SECOND}`,
      "-q:v", "2",
      path.join(framesDir, "frame-%04d.jpg"),
    ]);
    const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg")).sort();
    const durationSec = frames.length / FRAMES_PER_SECOND;

    // Detect + embed
    const detections: { descriptor: Float32Array; frameIdx: number }[] = [];
    for (let i = 0; i < frames.length; i++) {
      const framePath = path.join(framesDir, frames[i]);
      const frameBuffer = fs.readFileSync(framePath);
      const tensor = tf.node.decodeImage(frameBuffer, 3) as tf.Tensor3D;
      try {
        const results = await faceapi
          .detectAllFaces(tensor as any)
          .withFaceLandmarks()
          .withFaceDescriptors();
        for (const r of results) detections.push({ descriptor: r.descriptor, frameIdx: i });
      } finally {
        tensor.dispose();
      }
    }

    // Clustering greedy (stesso algoritmo di detectActorCandidates)
    interface SimpleCluster { centroid: Float32Array; members: Float32Array[]; }
    const clusters: SimpleCluster[] = [];
    for (const det of detections) {
      let best: { c: SimpleCluster; d: number } | null = null;
      for (const c of clusters) {
        const d = euclidean(det.descriptor, c.centroid);
        if (d < FACE_MATCH_THRESHOLD && (!best || d < best.d)) best = { c, d };
      }
      if (best) {
        best.c.members.push(det.descriptor);
        best.c.centroid = meanVec(best.c.members);
      } else {
        clusters.push({ centroid: det.descriptor, members: [det.descriptor] });
      }
    }

    // Filtro comparse brevi (stessa soglia)
    const totalFrames = Math.max(frames.length, 1);
    const minByPercent = Math.ceil(totalFrames * MIN_CLUSTER_PRESENCE);
    const minPresence = Math.max(MIN_CLUSTER_FRAMES, minByPercent);
    const validClusters = clusters
      .filter((c) => c.members.length >= minPresence)
      .sort((a, b) => b.members.length - a.members.length); // dominante per primo

    return {
      centroids: validClusters.map((c) => Array.from(c.centroid)),
      count: validClusters.length,
      durationSec,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Distanza euclidea esposta per il matching nella deduplicazione.
 */
export function euclideanDistance(a: number[], b: number[]): number {
  return euclidean(a, b);
}

/**
 * Calcola embedding di una singola foto (per uso quando l'utente carica
 * manualmente la foto di un attore).
 */
export async function computeEmbeddingFromBuffer(buffer: Buffer): Promise<Float32Array | null> {
  await ensureModelsLoaded();
  const tensor = tf.node.decodeImage(buffer, 3) as tf.Tensor3D;
  try {
    const det = await faceapi
      .detectSingleFace(tensor as any)
      .withFaceLandmarks()
      .withFaceDescriptor();
    return det?.descriptor ?? null;
  } finally {
    tensor.dispose();
  }
}
