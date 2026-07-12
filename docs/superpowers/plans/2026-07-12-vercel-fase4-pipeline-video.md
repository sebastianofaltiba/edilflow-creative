# Vercel/Supabase Migrazione — Fase 4: Pipeline Video (storage, ffmpeg, face-api, Gemini) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Portare la pipeline di analisi video (upload, riconoscimento facciale, deduplicazione, analisi Gemini) e le route rimanenti (`actors`, `hooks`, `videos`, `meta/campaign-link/:id/link-by-fb-video`) a Next.js su Vercel, sostituendo le dipendenze incompatibili con l'ambiente serverless.

**Architecture:** Tre sostituzioni tecniche rispetto al codice Express originale:
1. `ffmpeg` di sistema → `ffmpeg-static` (binario precompilato incluso nel bundle, path noto a runtime)
2. `@tensorflow/tfjs-node` (bindings nativi C++, incompatibili con serverless) → `@tensorflow/tfjs` + backend WASM (`@tensorflow/tfjs-backend-wasm`), nessuna compilazione nativa. `tf.node.decodeImage`/`tf.node.encodeJpeg` (API solo-nativa) sostituiti con `jpeg-js` (decoder/encoder JPEG puro JS) per costruire/leggere i tensori manualmente
3. Analisi asincrona "fire-and-forget" (Express: la funzione continua dopo la response) → `after()` di Next.js (Next 15+), il meccanismo ufficiale per eseguire lavoro dopo aver inviato la response su Vercel

**Rischio esplicito accettato:** il backend WASM di TensorFlow è più lento e la sua accuratezza sui volti non è stata validata empiricamente in questa sessione (richiederebbe scaricare video reali e confrontare i risultati — un test che tocca produzione, quindi soggetto allo stesso gate di conferma delle Fasi precedenti). Il codice è scritto per essere corretto per costruzione (stesso algoritmo, stessa soglia), ma la Task 11 di questo piano include un test empirico esplicito da eseguire con un video reale prima di considerare la pipeline pienamente affidabile.

**Tech Stack:** Next.js Route Handlers, `ffmpeg-static`, `@tensorflow/tfjs` + `@tensorflow/tfjs-backend-wasm`, `@vladmandic/face-api`, `jpeg-js`, `@google/generative-ai`, Supabase Storage

---

## Task 1: Dipendenze

**Files:**
- Modify: `web/package.json`

- [ ] **Step 1: Installare i pacchetti**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm install ffmpeg-static @tensorflow/tfjs @tensorflow/tfjs-backend-wasm @vladmandic/face-api jpeg-js @google/generative-ai node-fetch zod
```

- [ ] **Step 2: Verificare l'installazione**

```bash
node -e "require('ffmpeg-static'); require('@tensorflow/tfjs'); require('@tensorflow/tfjs-backend-wasm'); require('@vladmandic/face-api'); require('jpeg-js'); console.log('OK')"
```

Expected: `OK`

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/package.json web/package-lock.json
git commit -m "feat(web): add video pipeline dependencies (ffmpeg-static, tfjs-wasm, face-api, jpeg-js, gemini)"
```

---

## Task 2: `FaceRecognitionService` — porting a ffmpeg-static + tfjs WASM

**Files:**
- Create: `web/src/lib/video/face-recognition.ts`

Nota: `tf.node.decodeImage`/`tf.node.encodeJpeg` sono API esclusive del binding nativo e non esistono nel pacchetto `@tensorflow/tfjs` puro. Sostituite con `jpeg-js` per decode/encode manuale + `tf.tensor3d` per costruire il tensore.

- [ ] **Step 1: Scrivere il modulo**

```typescript
import * as tf from "@tensorflow/tfjs";
import "@tensorflow/tfjs-backend-wasm";
// Import dalla build "node-wasm" del pacchetto: la entry di default (require("@vladmandic/face-api"))
// risolve a dist/face-api.node.js, che richiede internamente @tensorflow/tfjs-node (bindings nativi
// che stiamo proprio evitando). dist/face-api.node-wasm.js è la build ufficiale del pacchetto pensata
// per @tensorflow/tfjs + backend WASM, verificata: richiede solo tfjs + tfjs-backend-wasm.
import * as faceapi from "@vladmandic/face-api/dist/face-api.node-wasm.js";
import jpeg from "jpeg-js";
import { spawn } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import ffmpegPath from "ffmpeg-static";
import type { SupabaseClient } from "@supabase/supabase-js";
import { uploadActorPhotoDraft } from "@/lib/storage";

const MODELS_PATH = path.join(process.cwd(), "src", "face-models");

export const FACE_MATCH_THRESHOLD = 0.45;
export const MIN_CLUSTER_PRESENCE = 0.03;
export const MIN_CLUSTER_FRAMES = 2;
export const FRAMES_PER_SECOND = 3;

let modelsLoaded = false;
let backendReady = false;

async function ensureModelsLoaded() {
  if (!backendReady) {
    await tf.setBackend("wasm");
    await tf.ready();
    backendReady = true;
  }
  if (modelsLoaded) return;
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
  modelsLoaded = true;
  console.log("✓ face-api models loaded (WASM backend)");
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath as unknown as string, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d.toString()));
    p.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/**
 * Decodifica un JPEG in un tf.Tensor3D [H, W, 3] (RGB, senza alpha).
 * Sostituisce tf.node.decodeImage (solo-nativo).
 */
function decodeJpegToTensor(buffer: Buffer): tf.Tensor3D {
  const decoded = jpeg.decode(buffer, { useTArray: true });
  const { width, height, data } = decoded; // data: Uint8Array RGBA
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < data.length; i += 4, j += 3) {
    rgb[j] = data[i];
    rgb[j + 1] = data[i + 1];
    rgb[j + 2] = data[i + 2];
  }
  return tf.tensor3d(rgb, [height, width, 3], "int32");
}

/**
 * Codifica un tf.Tensor3D [H, W, 3] in JPEG. Sostituisce tf.node.encodeJpeg.
 */
async function encodeTensorToJpeg(tensor: tf.Tensor3D, quality = 90): Promise<Buffer> {
  const [height, width] = tensor.shape;
  const data = await tensor.data();
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    rgba[j] = data[i];
    rgba[j + 1] = data[i + 1];
    rgba[j + 2] = data[i + 2];
    rgba[j + 3] = 255;
  }
  const encoded = jpeg.encode({ data: rgba, width, height }, quality);
  return Buffer.from(encoded.data);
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
  faceArea: number;
  frameBuffer: Buffer;
  box: { x: number; y: number; w: number; h: number };
}

interface Cluster {
  id: number;
  centroid: Float32Array;
  members: FaceDetection[];
}

export interface ActorCandidate {
  actorId: string | null;
  matchDistance?: number;
  isNew: boolean;
  embedding: number[];
  photoStorageUrl: string;
  photoIsTempDraft: boolean;
  presencePercent: number;
  framesCount: number;
  timeRange: { start: number; end: number };
  suggestedName?: string;
  suggestedGender?: "M" | "F" | "?";
  suggestedRegion?: "Nord" | "Centro" | "Sud" | null;
}

async function cropFaceFromFrame(det: FaceDetection): Promise<Buffer> {
  const tensor = decodeJpegToTensor(det.frameBuffer);
  try {
    const [H, W] = [tensor.shape[0], tensor.shape[1]];
    const { x, y, w, h } = det.box;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const side = Math.max(w, h) * 1.6;
    const s = Math.min(side, W, H);
    const sx = Math.max(0, Math.min(W - s, cx - s / 2));
    const sy = Math.max(0, Math.min(H - s, cy - s / 2));
    const cropped = tf.slice(tensor, [Math.round(sy), Math.round(sx), 0], [Math.round(s), Math.round(s), 3]) as tf.Tensor3D;
    try {
      return await encodeTensorToJpeg(cropped, 90);
    } finally {
      cropped.dispose();
    }
  } finally {
    tensor.dispose();
  }
}

export async function detectActorCandidates(
  supabase: SupabaseClient,
  videoUrl: string,
  videoIdHint?: string
): Promise<ActorCandidate[]> {
  await ensureModelsLoaded();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-rec-"));
  try {
    const videoPath = path.join(tmpDir, "video.mp4");
    const resp = await fetch(videoUrl);
    if (!resp.ok) throw new Error(`Video fetch failed: ${resp.status}`);
    const arrayBuffer = await resp.arrayBuffer();
    fs.writeFileSync(videoPath, Buffer.from(arrayBuffer));

    const framesDir = path.join(tmpDir, "frames");
    fs.mkdirSync(framesDir);
    await runFfmpeg(["-i", videoPath, "-vf", `fps=${FRAMES_PER_SECOND}`, "-q:v", "2", path.join(framesDir, "frame-%04d.jpg")]);
    const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg")).sort();
    console.log(`🎞  Face recognition: ${frames.length} frame estratti${videoIdHint ? ` (video ${videoIdHint})` : ""}`);

    const detections: FaceDetection[] = [];
    for (let i = 0; i < frames.length; i++) {
      const framePath = path.join(framesDir, frames[i]);
      const frameBuffer = fs.readFileSync(framePath);
      const tensor = decodeJpegToTensor(frameBuffer);
      try {
        const results = await faceapi.detectAllFaces(tensor as any).withFaceLandmarks().withFaceDescriptors();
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

    const totalFrames = Math.max(frames.length, 1);
    const minByPercent = Math.ceil(totalFrames * MIN_CLUSTER_PRESENCE);
    const minPresence = Math.max(MIN_CLUSTER_FRAMES, minByPercent);
    const validClusters = clusters.filter((c) => c.members.length >= minPresence);
    console.log(`👥 Face recognition: ${validClusters.length} candidati validi`);

    const { data: dbActors } = await supabase.from("actors").select("*").not("face_embedding", "eq", "{}");

    const candidates: ActorCandidate[] = [];
    const matchedDbIds = new Set<string>();

    for (const cluster of validClusters) {
      const presencePercent = (cluster.members.length / totalFrames) * 100;
      const timestamps = cluster.members.map((m) => m.timestamp);
      const timeRange = { start: Math.min(...timestamps), end: Math.max(...timestamps) };

      let bestMatch: { actor: any; distance: number } | null = null;
      for (const a of dbActors || []) {
        if (matchedDbIds.has(a.id)) continue;
        if (!a.face_embedding || a.face_embedding.length === 0) continue;
        const d = euclidean(cluster.centroid, a.face_embedding as number[]);
        if (!bestMatch || d < bestMatch.distance) bestMatch = { actor: a, distance: d };
      }

      const bestDet = cluster.members.reduce((a, b) => (a.faceArea > b.faceArea ? a : b));
      const photoBuf = await cropFaceFromFrame(bestDet);

      if (bestMatch && bestMatch.distance < FACE_MATCH_THRESHOLD) {
        matchedDbIds.add(bestMatch.actor.id);
        candidates.push({
          actorId: bestMatch.actor.id,
          matchDistance: bestMatch.distance,
          isNew: false,
          embedding: Array.from(cluster.centroid),
          photoStorageUrl: bestMatch.actor.photo_url || "",
          photoIsTempDraft: false,
          presencePercent: Math.round(presencePercent),
          framesCount: cluster.members.length,
          timeRange,
        });
        continue;
      }

      const draftKey = await uploadActorPhotoDraft(supabase, photoBuf, "image/jpeg");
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

    console.log(`✓ Face recognition: ${candidates.length} candidati (${candidates.filter((c) => !c.isNew).length} match DB, ${candidates.filter((c) => c.isNew).length} nuovi)`);
    return candidates;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function computeVideoFaceCentroids(
  videoBuffer: Buffer
): Promise<{ centroids: number[][]; count: number; durationSec: number }> {
  await ensureModelsLoaded();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-sig-"));
  try {
    const videoPath = path.join(tmpDir, "video.mp4");
    fs.writeFileSync(videoPath, videoBuffer);

    const framesDir = path.join(tmpDir, "frames");
    fs.mkdirSync(framesDir);
    await runFfmpeg(["-i", videoPath, "-vf", `fps=${FRAMES_PER_SECOND}`, "-q:v", "2", path.join(framesDir, "frame-%04d.jpg")]);
    const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg")).sort();
    const durationSec = frames.length / FRAMES_PER_SECOND;

    const detections: { descriptor: Float32Array; frameIdx: number }[] = [];
    for (let i = 0; i < frames.length; i++) {
      const framePath = path.join(framesDir, frames[i]);
      const frameBuffer = fs.readFileSync(framePath);
      const tensor = decodeJpegToTensor(frameBuffer);
      try {
        const results = await faceapi.detectAllFaces(tensor as any).withFaceLandmarks().withFaceDescriptors();
        for (const r of results) detections.push({ descriptor: r.descriptor, frameIdx: i });
      } finally {
        tensor.dispose();
      }
    }

    interface SimpleCluster {
      centroid: Float32Array;
      members: Float32Array[];
    }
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

    const totalFrames = Math.max(frames.length, 1);
    const minByPercent = Math.ceil(totalFrames * MIN_CLUSTER_PRESENCE);
    const minPresence = Math.max(MIN_CLUSTER_FRAMES, minByPercent);
    const validClusters = clusters.filter((c) => c.members.length >= minPresence).sort((a, b) => b.members.length - a.members.length);

    return {
      centroids: validClusters.map((c) => Array.from(c.centroid)),
      count: validClusters.length,
      durationSec,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function euclideanDistance(a: number[], b: number[]): number {
  return euclidean(a, b);
}

export async function computeEmbeddingFromBuffer(buffer: Buffer): Promise<Float32Array | null> {
  await ensureModelsLoaded();
  const tensor = decodeJpegToTensor(buffer);
  try {
    const det = await faceapi.detectSingleFace(tensor as any).withFaceLandmarks().withFaceDescriptor();
    return det?.descriptor ?? null;
  } finally {
    tensor.dispose();
  }
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/lib/video/face-recognition.ts web/src/face-models
git commit -m "feat(web): port FaceRecognitionService to ffmpeg-static + tfjs WASM backend"
```

---

## Task 3: `VideoDeduplicationService` — porting a ffmpeg-static

**Files:**
- Create: `web/src/lib/video/deduplication.ts`

- [ ] **Step 1: Scrivere il modulo**

```typescript
import crypto from "crypto";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import ffmpegPath from "ffmpeg-static";
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeVideoFaceCentroids, euclideanDistance } from "./face-recognition";

const AUDIO_SKIP_SECONDS = 10;
const AUDIO_TAIL_SECONDS = 10;
const FACE_MATCH_DISTANCE = 0.45;
const FACE_CONFIDENCE_FLOOR = 0.55;

export type MatchSource = "fingerprint" | "audioFingerprint" | "audioFingerprintTail" | "faceSignature" | "none";

export interface DuplicateMatch {
  videoId: string;
  videoName: string;
  source: MatchSource;
  confidence: number;
}

async function extractAndHashAudio(videoBuffer: Buffer, ffmpegSegmentArgs: string[]): Promise<string | null> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-fp-"));
  try {
    const videoPath = path.join(tmpDir, "video.mp4");
    const audioPath = path.join(tmpDir, "audio.pcm");
    fs.writeFileSync(videoPath, videoBuffer);
    await new Promise<void>((resolve, reject) => {
      const p = spawn(
        ffmpegPath as unknown as string,
        [...ffmpegSegmentArgs, "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-y", audioPath],
        { stdio: ["ignore", "ignore", "pipe"] }
      );
      let stderr = "";
      p.stderr.on("data", (d) => {
        stderr += d.toString();
      });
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

export async function computeAudioFingerprint(videoBuffer: Buffer): Promise<string | null> {
  return extractAndHashAudio(videoBuffer, ["-ss", String(AUDIO_SKIP_SECONDS)]);
}

export async function computeAudioFingerprintTail(videoBuffer: Buffer): Promise<string | null> {
  return extractAndHashAudio(videoBuffer, ["-sseof", `-${AUDIO_TAIL_SECONDS}`]);
}

export async function findDuplicateVideo(
  supabase: SupabaseClient,
  byteFingerprint: string,
  videoBuffer: Buffer
): Promise<DuplicateMatch | null> {
  const { data: byByte } = await supabase.from("videos").select("id, name").eq("fingerprint", byteFingerprint).maybeSingle();
  if (byByte) {
    return { videoId: byByte.id, videoName: byByte.name, source: "fingerprint", confidence: 1.0 };
  }

  const audioFp = await computeAudioFingerprint(videoBuffer);
  if (audioFp) {
    const { data: byAudio } = await supabase.from("videos").select("id, name").eq("audio_fingerprint", audioFp).maybeSingle();
    if (byAudio) {
      return { videoId: byAudio.id, videoName: byAudio.name, source: "audioFingerprint", confidence: 0.98 };
    }
  }

  const audioFpTail = await computeAudioFingerprintTail(videoBuffer);
  if (audioFpTail) {
    const { data: byAudioTail } = await supabase.from("videos").select("id, name").eq("audio_fingerprint_tail", audioFpTail).maybeSingle();
    if (byAudioTail) {
      return { videoId: byAudioTail.id, videoName: byAudioTail.name, source: "audioFingerprintTail", confidence: 0.95 };
    }
  }

  let face: { centroids: number[][]; count: number; durationSec: number };
  try {
    face = await computeVideoFaceCentroids(videoBuffer);
  } catch (e) {
    console.warn("computeVideoFaceCentroids failed:", e instanceof Error ? e.message : e);
    return null;
  }
  if (face.count === 0) return null;

  const { data: candidates } = await supabase
    .from("videos")
    .select("id, name, face_signature, face_signatures, duration")
    .eq("face_count", face.count);

  let best: { videoId: string; videoName: string; confidence: number } | null = null;
  for (const cand of candidates || []) {
    const candCentroids: number[][] = Array.isArray(cand.face_signatures)
      ? (cand.face_signatures as unknown as number[][])
      : cand.face_signature && cand.face_signature.length > 0
        ? [cand.face_signature]
        : [];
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
        totalScore += 1 - bestDist / FACE_MATCH_DISTANCE;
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

export async function computeAllSignatures(videoBuffer: Buffer): Promise<{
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
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/lib/video/deduplication.ts
git commit -m "feat(web): port VideoDeduplicationService to ffmpeg-static"
```

---

## Task 4: `GeminiService` — porting (nessuna dipendenza nativa, solo adattamento import)

**Files:**
- Create: `web/src/lib/video/gemini.ts`

- [ ] **Step 1: Scrivere il modulo**

```typescript
import { GoogleGenerativeAI } from "@google/generative-ai";
import { GoogleAIFileManager, FileState } from "@google/generative-ai/server";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || "");
const fileManager = new GoogleAIFileManager(process.env.GEMINI_API_KEY || "");

let geminiQueue: Promise<unknown> = Promise.resolve();
function runOnGeminiQueue<T>(task: () => Promise<T>): Promise<T> {
  const next = geminiQueue.then(task, task);
  geminiQueue = next.catch(() => undefined);
  return next;
}

const RETRY_DELAYS_MS = [5000, 15000, 45000];
function isTransientError(err: any): boolean {
  const status: number | undefined = err?.status;
  if (status === 503 || status === 429 || status === 502 || status === 504 || status === 500) return true;
  const msg = String(err?.message || "");
  if (msg.includes("fetch failed") || msg.includes("network") || msg.includes("ECONNRESET") || msg.includes("ETIMEDOUT") || msg.includes("socket hang up") || msg.includes("ENOTFOUND")) return true;
  const code = err?.code || err?.cause?.code;
  if (code === "ECONNRESET" || code === "ETIMEDOUT" || code === "ENOTFOUND" || code === "UND_ERR_SOCKET" || code === "UND_ERR_CONNECT_TIMEOUT") return true;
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

export interface AnalysisResult {
  description: string;
  spokenCopy: string;
  hook: string;
  body: string;
  cta: string;
  candidateAnalysis?: Array<{ tempId: string; gender?: "M" | "F" | "?"; region?: "Nord" | "Centro" | "Sud" | null; suggestedName?: string }>;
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
  examples?: Array<{ title: string; description: string }>;
}

export async function analyzeVideo(
  videoUrl: string,
  uspOptions: UspWithExamples[],
  candidatePhotos: CandidatePhoto[] = [],
  partialData?: { usp?: string }
): Promise<AnalysisResult> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY not configured");
  }

  const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash-lite" });

  const uspLabels = uspOptions
    .map((u) => {
      let block = `- ${u.label}: ${u.description}`;
      if (u.examples && u.examples.length > 0) {
        block += `\n  Esempi recenti già classificati come "${u.label}":`;
        for (const ex of u.examples) {
          block += `\n    • ${ex.title}: ${ex.description.slice(0, 150)}`;
        }
      }
      return block;
    })
    .join("\n");
  const needUsp = !partialData?.usp;

  const candidatesSection =
    candidatePhotos.length > 0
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

` : ""}Importante:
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

  const { uploadedFileName, uploadedFileUri, uploadedMimeType } = await runOnGeminiQueue(async () => {
    const videoResponse = await fetch(videoUrl);
    if (!videoResponse.ok) {
      throw new Error(`Failed to fetch video: ${videoResponse.statusText}`);
    }
    let videoBuffer: Buffer | null = Buffer.from(await videoResponse.arrayBuffer());

    const sizeMB = (videoBuffer.length / 1024 / 1024).toFixed(1);
    console.log(`📤 Uploading video to Gemini Files API (${sizeMB} MB)...`);
    const buf = videoBuffer;
    const uploadResult = await callWithRetry(
      () => fileManager.uploadFile(buf, { mimeType: "video/mp4", displayName: `video-${Date.now()}.mp4` }),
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

  const parts: any[] = [{ fileData: { mimeType: uploadedMimeType, fileUri: uploadedFileUri } }];

  for (let i = 0; i < candidatePhotos.length; i++) {
    const c = candidatePhotos[i];
    parts.push({ text: `Foto ${i + 1} (tempId="${c.tempId}"):` });
    parts.push({ inlineData: { mimeType: c.mimeType, data: c.photoBuffer.toString("base64") } });
  }

  parts.push({ text: prompt });

  try {
    const response = await callWithRetry(
      () => runOnGeminiQueue(() => model.generateContent({ contents: [{ role: "user", parts }] })),
      "Gemini generateContent"
    );

    const responseText = response.response.candidates?.[0]?.content?.parts?.[0]?.text || "";

    const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/) || responseText.match(/(\{[\s\S]*\})/);
    const cleanJson = jsonMatch ? jsonMatch[1].trim() : responseText.trim();
    const analysis: AnalysisResult = JSON.parse(cleanJson);

    if (analysis.usp && !analysis.usps) analysis.usps = [analysis.usp];
    if (!needUsp && partialData?.usp) analysis.usps = [partialData.usp];

    return analysis;
  } finally {
    fileManager.deleteFile(uploadedFileName).catch((e) => console.warn(`⚠️  Could not delete Gemini file ${uploadedFileName}:`, e?.message));
  }
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/lib/video/gemini.ts
git commit -m "feat(web): port GeminiService for video analysis"
```

---

## Task 5: `POST/GET /api/actors` — upload foto + embedding

**Files:**
- Create: `web/src/app/api/actors/route.ts`
- Create: `web/src/app/api/actors/[id]/route.ts`

- [ ] **Step 1: Scrivere `route.ts` (GET lista, POST nuovo)**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth, requireRole } from "@/lib/api-auth";
import { getSignedStorageUrl, uploadActorPhoto } from "@/lib/storage";
import { computeEmbeddingFromBuffer } from "@/lib/video/face-recognition";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase.from("actors").select("*, video_actors(count)").order("name");
  if (error) {
    console.error("Get actors error:", error);
    return NextResponse.json({ error: "Failed to fetch actors" }, { status: 500 });
  }

  const result = await Promise.all(
    (data || []).map(async (a: any) => ({
      id: a.id,
      name: a.name,
      gender: a.gender,
      region: a.region,
      photoUrl: a.photo_url ? await getSignedStorageUrl(supabase, a.photo_url) : null,
      videoCount: a.video_actors?.[0]?.count ?? 0,
    }))
  );

  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;

  const formData = await req.formData();
  const name = String(formData.get("name") || "").trim();
  const gender = formData.get("gender") ? String(formData.get("gender")) : null;
  const region = formData.get("region") ? String(formData.get("region")) : null;
  const photo = formData.get("photo") as File | null;

  if (!name) {
    return NextResponse.json({ error: "name è richiesto" }, { status: 400 });
  }

  let photoUrl: string | null = null;
  let faceEmbedding: number[] = [];
  if (photo) {
    const buffer = Buffer.from(await photo.arrayBuffer());
    photoUrl = await uploadActorPhoto(supabase, name, buffer, photo.type || "image/jpeg");
    try {
      const embedding = await computeEmbeddingFromBuffer(buffer);
      if (embedding) faceEmbedding = Array.from(embedding);
    } catch (e) {
      console.warn("computeEmbeddingFromBuffer failed:", e instanceof Error ? e.message : e);
    }
  }

  const { data, error } = await supabase
    .from("actors")
    .insert({ name, gender, region, photo_url: photoUrl, face_embedding: faceEmbedding })
    .select()
    .single();

  if (error) {
    console.error("Create actor error:", error);
    return NextResponse.json({ error: "Failed to create actor" }, { status: 500 });
  }

  return NextResponse.json(
    { id: data.id, name: data.name, gender: data.gender, region: data.region, photoUrl: photoUrl ? await getSignedStorageUrl(supabase, photoUrl) : null, videoCount: 0 },
    { status: 201 }
  );
}
```

- [ ] **Step 2: Scrivere `[id]/route.ts` (PUT, DELETE)**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth, requireRole } from "@/lib/api-auth";
import { deleteFromStorage } from "@/lib/storage";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const { name, gender, region } = body;

  const { data: existing } = await supabase.from("actors").select("*").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Actor non trovato" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("actors")
    .update({
      name: name?.trim() || existing.name,
      gender: gender !== undefined ? gender : existing.gender,
      region: region !== undefined ? region : existing.region,
    })
    .eq("id", id)
    .select()
    .single();

  if (error) {
    console.error("Update actor error:", error);
    return NextResponse.json({ error: "Failed to update actor" }, { status: 500 });
  }

  return NextResponse.json({ id: data.id, name: data.name, gender: data.gender, region: data.region });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("actors").select("photo_url").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Actor non trovato" }, { status: 404 });
  }
  if (existing.photo_url) await deleteFromStorage(supabase, existing.photo_url);

  const { error } = await supabase.from("actors").delete().eq("id", id);
  if (error) {
    console.error("Delete actor error:", error);
    return NextResponse.json({ error: "Failed to delete actor" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
```

- [ ] **Step 3: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/app/api/actors/
git commit -m "feat(web): port actors routes (upload photo + face embedding) to Next.js"
```

---

## Task 6: `PUT/DELETE /api/hooks/:id`, `GET /api/hooks`

**Files:**
- Create: `web/src/app/api/hooks/route.ts`
- Create: `web/src/app/api/hooks/[id]/video/route.ts`
- Create: `web/src/app/api/hooks/[id]/route.ts`

- [ ] **Step 1: Scrivere `route.ts` (GET lista)**

```typescript
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl } from "@/lib/storage";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase
    .from("hooks")
    .select("id, name, video_id, storage_url, created_at, videos(id, name)")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Get hooks error:", error);
    return NextResponse.json({ error: "Errore nel caricamento degli hook" }, { status: 500 });
  }

  const result = await Promise.all(
    (data || []).map(async (h: any) => ({
      id: h.id,
      name: h.name,
      videoId: h.video_id,
      videoName: h.videos?.name,
      storageUrl: h.storage_url,
      videoUrl: h.storage_url ? await getSignedStorageUrl(supabase, h.storage_url) : null,
      createdAt: h.created_at,
    }))
  );

  return NextResponse.json(result);
}
```

- [ ] **Step 2: Scrivere `[id]/video/route.ts` (PUT upload)**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { uploadHookVideo, getSignedStorageUrl, deleteFromStorage } from "@/lib/storage";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: hook } = await supabase.from("hooks").select("*").eq("id", id).single();
  if (!hook) {
    return NextResponse.json({ error: "Hook non trovato" }, { status: 404 });
  }

  const formData = await req.formData();
  const video = formData.get("video") as File | null;
  if (!video) {
    return NextResponse.json({ error: "Nessun file video" }, { status: 400 });
  }

  if (hook.storage_url) {
    await deleteFromStorage(supabase, hook.storage_url);
  }

  const buffer = Buffer.from(await video.arrayBuffer());
  const storageUrl = await uploadHookVideo(supabase, hook.name, buffer, video.type || "video/mp4");
  await supabase.from("hooks").update({ storage_url: storageUrl }).eq("id", hook.id);
  const videoUrl = await getSignedStorageUrl(supabase, storageUrl);

  return NextResponse.json({ success: true, storageUrl, videoUrl });
}
```

- [ ] **Step 3: Scrivere `[id]/route.ts` (DELETE)**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { deleteFromStorage } from "@/lib/storage";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: hook } = await supabase.from("hooks").select("storage_url").eq("id", id).single();
  if (hook?.storage_url) {
    await deleteFromStorage(supabase, hook.storage_url);
  }

  const { error } = await supabase.from("hooks").delete().eq("id", id);
  if (error) {
    console.error("Delete hook error:", error);
    return NextResponse.json({ error: "Errore nell'eliminazione dell'hook" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
```

- [ ] **Step 4: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 5: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/app/api/hooks/
git commit -m "feat(web): port hooks routes to Next.js"
```

---

## Task 7: `videos.ts` — analisi asincrona con `after()`

**Files:**
- Create: `web/src/lib/video/trigger-analysis.ts`

Nota: `after()` (da `next/server`, Next 15+) è il meccanismo ufficiale per eseguire lavoro dopo l'invio della response su Vercel — sostituisce il "fire-and-forget" di Express (`triggerAnalysis(...)` senza await), che su Vercel serverless verrebbe interrotto non appena la response è inviata.

- [ ] **Step 1: Scrivere il modulo**

```typescript
import type { SupabaseClient } from "@supabase/supabase-js";
import { getFileAsBase64, getSignedStorageUrl } from "@/lib/storage";
import { analyzeVideo } from "@/lib/video/gemini";
import { detectActorCandidates, ActorCandidate } from "@/lib/video/face-recognition";

export async function triggerAnalysis(
  supabase: SupabaseClient,
  videoId: string,
  storageUrl: string,
  preSelectedUsp?: string,
  preSelectedActorIds?: string[]
) {
  try {
    const videoUrl = await getSignedStorageUrl(supabase, storageUrl);

    const { data: usps } = await supabase.from("usps").select("label, description");
    const uspOptions = await Promise.all(
      (usps || []).map(async (u: any) => {
        const { data: examples } = await supabase
          .from("videos")
          .select("name, description, video_usps!inner(usp_id)")
          .eq("status", "completed")
          .not("description", "is", null)
          .order("created_at", { ascending: false })
          .limit(3);
        return {
          label: u.label,
          description: u.description,
          examples: (examples || []).map((v: any) => ({ title: v.name, description: v.description || "" })),
        };
      })
    );

    let candidates: ActorCandidate[] = [];
    if (!(preSelectedActorIds && preSelectedActorIds.length > 0)) {
      try {
        candidates = await detectActorCandidates(supabase, videoUrl, videoId);
      } catch (err) {
        console.warn(`⚠️  Face recognition failed for ${videoId}, proceeding without:`, err);
      }
    }

    const candidateRecords = candidates.map((c, i) => ({ ...c, tempId: `cand-${i + 1}` }));

    const candidatePhotos: { tempId: string; photoBuffer: Buffer; mimeType: string }[] = [];
    for (const c of candidateRecords) {
      if (!c.photoStorageUrl) continue;
      try {
        const { data, mimeType } = await getFileAsBase64(supabase, c.photoStorageUrl);
        candidatePhotos.push({ tempId: c.tempId, photoBuffer: Buffer.from(data, "base64"), mimeType });
      } catch {
        console.warn(`⚠️  Could not load candidate photo ${c.photoStorageUrl}`);
      }
    }

    const partialData: { usp?: string } = {};
    if (preSelectedUsp) partialData.usp = preSelectedUsp;

    const analysis: any = await analyzeVideo(videoUrl, uspOptions, candidatePhotos, partialData);

    const candidateAnalysisById = new Map((analysis.candidateAnalysis || []).map((a: any) => [a.tempId, a]));
    const enrichedCandidates = candidateRecords.map((c) => {
      const g = candidateAnalysisById.get(c.tempId) as any;
      return {
        tempId: c.tempId,
        actorId: c.actorId,
        isNew: c.isNew,
        photoStorageUrl: c.photoStorageUrl,
        photoIsTempDraft: c.photoIsTempDraft,
        embedding: c.embedding,
        presencePercent: c.presencePercent,
        framesCount: c.framesCount,
        timeRange: c.timeRange,
        matchDistance: c.matchDistance,
        suggestedName: g?.suggestedName || "",
        suggestedGender: g?.gender || null,
        suggestedRegion: g?.region || null,
      };
    });

    if (preSelectedActorIds && preSelectedActorIds.length > 0) {
      const { data: selected } = await supabase.from("actors").select("*").in("id", preSelectedActorIds);
      for (const a of selected || []) {
        enrichedCandidates.push({
          tempId: `forced-${a.id}`,
          actorId: a.id,
          isNew: false,
          photoStorageUrl: a.photo_url || "",
          photoIsTempDraft: false,
          embedding: a.face_embedding || [],
          presencePercent: 100,
          framesCount: 0,
          timeRange: { start: 0, end: 0 },
          matchDistance: 0,
          suggestedName: a.name,
          suggestedGender: a.gender,
          suggestedRegion: a.region,
        });
      }
    }

    const finalAnalysisData = {
      description: analysis.description,
      spokenCopy: analysis.spokenCopy,
      hook: analysis.hook,
      body: analysis.body,
      cta: analysis.cta,
      usp: analysis.usp,
      usps: analysis.usps || (analysis.usp ? [analysis.usp] : []),
      uspReason: analysis.uspReason,
      seasonality: analysis.seasonality,
      seasonalityReason: analysis.seasonalityReason,
      duration: analysis.duration,
      candidates: enrichedCandidates,
    };

    await supabase.from("videos").update({ status: "pending_review", analysis_data: finalAnalysisData }).eq("id", videoId).eq("status", "analyzing");
    console.log(`✓ Analysis ready for review — video ${videoId}`);
  } catch (error) {
    console.error(`✗ Analysis failed for video ${videoId}:`, error);
    const msg = error instanceof Error ? error.message : String(error);
    await supabase.from("videos").update({ status: "analysis_failed", analysis_data: { error: msg } }).eq("id", videoId).eq("status", "analyzing");
  }
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/lib/video/trigger-analysis.ts
git commit -m "feat(web): port video analysis trigger (Gemini + face recognition orchestration)"
```

---

## Task 8: Route `/api/videos` (upload, lista, dettaglio, confirm, delete, cancel/retry)

**Files:**
- Create: `web/src/app/api/videos/upload/route.ts`
- Create: `web/src/app/api/videos/route.ts`
- Create: `web/src/app/api/videos/[id]/route.ts`
- Create: `web/src/app/api/videos/[id]/url/route.ts`
- Create: `web/src/app/api/videos/[id]/confirm/route.ts`
- Create: `web/src/app/api/videos/[id]/cancel-analysis/route.ts`
- Create: `web/src/app/api/videos/[id]/retry-analysis/route.ts`
- Create: `web/src/app/api/videos/analysis-status/[id]/route.ts`

- [ ] **Step 1: Scrivere `upload/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { z } from "zod";
import { requireAuth, requireRole } from "@/lib/api-auth";
import { createFingerprint, uploadToStorage } from "@/lib/storage";
import { triggerAnalysis } from "@/lib/video/trigger-analysis";

const VideoUploadSchema = z.object({ name: z.string().min(1, "Video name is required") });

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;

  const formData = await req.formData();
  const file = formData.get("video") as File | null;
  if (!file) {
    return NextResponse.json({ error: "No video file provided" }, { status: 400 });
  }

  const validation = VideoUploadSchema.safeParse({ name: formData.get("name") });
  if (!validation.success) {
    return NextResponse.json({ errors: validation.error.flatten() }, { status: 400 });
  }
  const { name } = validation.data;

  const preSelectedUsp = (formData.get("uspLabel") as string) || undefined;
  let preSelectedActorIds: string[] = [];
  const actorIdsRaw = formData.get("actorIds") as string | null;
  if (actorIdsRaw) {
    try {
      const parsed = JSON.parse(actorIdsRaw);
      if (Array.isArray(parsed) && parsed.every((id: unknown) => typeof id === "string")) {
        preSelectedActorIds = parsed;
      }
    } catch {
      return NextResponse.json({ error: "actorIds must be a valid JSON array of strings" }, { status: 400 });
    }
  }

  const fileBuffer = Buffer.from(await file.arrayBuffer());
  const fingerprint = createFingerprint(fileBuffer);

  const { data: existingVideo } = await supabase.from("videos").select("*").eq("fingerprint", fingerprint).maybeSingle();
  if (existingVideo) {
    return NextResponse.json({ message: "Duplicate video detected", video: existingVideo }, { status: 409 });
  }

  const path = `videos/${Date.now()}-${name}`;
  const storageUrl = await uploadToStorage(supabase, path, fileBuffer, "video/mp4");

  const { data: video, error } = await supabase.from("videos").insert({ name, fingerprint, storage_url: storageUrl, duration: 0 }).select().single();
  if (error || !video) {
    console.error("Upload error:", error);
    return NextResponse.json({ error: "Failed to upload video" }, { status: 500 });
  }

  const hasUsp = !!preSelectedUsp;
  const hasActors = preSelectedActorIds.length > 0;

  if (hasUsp && hasActors) {
    const actors = preSelectedActorIds.map((id) => ({ actorId: id, name: "", confidence: 1.0 }));
    const partialAnalysis = { description: "", actors, usp: preSelectedUsp!, seasonality: [], duration: 0 };
    await supabase.from("videos").update({ status: "pending_review", analysis_data: partialAnalysis }).eq("id", video.id).eq("status", "analyzing");
    console.log(`✓ Skipped Gemini (pre-selected) — video ${video.id}`);
  } else {
    after(() => triggerAnalysis(supabase, video.id, storageUrl, preSelectedUsp, preSelectedActorIds));
  }

  return NextResponse.json({ id: video.id, name: video.name, status: "analyzing", createdAt: video.created_at });
}
```

- [ ] **Step 2: Scrivere `analysis-status/[id]/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl } from "@/lib/storage";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  if (video.status === "pending_review") {
    const analysis = video.analysis_data as any;
    if (analysis?.candidates) {
      for (const c of analysis.candidates) {
        if (c.photoStorageUrl) {
          try {
            c.photoUrl = await getSignedStorageUrl(supabase, c.photoStorageUrl);
          } catch {}
        }
      }
    }
    return NextResponse.json({ id: video.id, name: video.name, status: "pending_review", analysis });
  }

  if (video.status === "analysis_failed") {
    const data = video.analysis_data as any;
    return NextResponse.json({ id: video.id, name: video.name, status: "analysis_failed", error: data?.error || "Errore sconosciuto" });
  }

  if (video.status === "completed") {
    const { data: usps } = await supabase.from("video_usps").select("usps(label)").eq("video_id", id);
    const { data: actors } = await supabase.from("video_actors").select("confidence, actors(id, name, gender, region)").eq("video_id", id);
    return NextResponse.json({
      id: video.id,
      name: video.name,
      status: "completed",
      description: video.description,
      seasonality: video.seasonality,
      usps: (usps || []).map((u: any) => u.usps?.label).filter(Boolean),
      actors: (actors || []).map((va: any) => ({ id: va.actors?.id, name: va.actors?.name, gender: va.actors?.gender, region: va.actors?.region, confidence: va.confidence })),
    });
  }

  return NextResponse.json({ id: video.id, name: video.name, status: "analyzing" });
}
```

- [ ] **Step 3: Scrivere `route.ts` (GET lista)**

```typescript
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data: videos, error } = await supabase
    .from("videos")
    .select("*, video_usps(usps(id, label)), video_actors(confidence, actors(id, name, gender, region))")
    .order("name");

  if (error) {
    console.error("Get videos error:", error);
    return NextResponse.json({ error: "Failed to fetch videos" }, { status: 500 });
  }

  const result = (videos || []).map((v: any) => {
    const analysisData = v.analysis_data || {};
    const isPending = v.status === "pending_review";
    const isFailed = v.status === "analysis_failed";
    const usps = (v.video_usps || []).map((r: any) => r.usps).filter(Boolean);
    const actors = (v.video_actors || []).map((r: any) => r.actors).filter(Boolean).sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));

    return {
      id: v.id,
      name: v.name,
      status: v.status,
      updatedAt: v.updated_at,
      analysisError: isFailed ? analysisData.error || "Errore sconosciuto" : null,
      description: isPending ? analysisData.description : v.description,
      duration: v.duration,
      seasonality: isPending ? analysisData.seasonality || [] : v.seasonality,
      usp: isPending ? analysisData.usp || null : usps.map((u: any) => u.label).join(", ") || null,
      usps: isPending ? (analysisData.usp ? [analysisData.usp] : []) : usps.map((u: any) => u.label),
      actors: isPending
        ? (analysisData.actors || []).map((a: any) => ({ id: a.actorId || null, name: a.name, gender: a.gender, region: a.region }))
        : actors.map((a: any) => ({ id: a.id, name: a.name, gender: a.gender, region: a.region })),
      createdAt: v.created_at,
    };
  });

  return NextResponse.json(result);
}
```

- [ ] **Step 4: Scrivere `[id]/route.ts` (GET dettaglio, DELETE)**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl, deleteFromStorage } from "@/lib/storage";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase
    .from("videos")
    .select("*, video_usps(usps(id, label)), video_actors(confidence, actors(id, name, gender, region))")
    .eq("id", id)
    .single();

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const videoUrl = await getSignedStorageUrl(supabase, video.storage_url);
  const usps = (video.video_usps || []).map((r: any) => r.usps).filter(Boolean);
  const actors = (video.video_actors || []).map((r: any) => r.actors).filter(Boolean);

  return NextResponse.json({
    id: video.id,
    name: video.name,
    description: video.description,
    spokenCopy: video.spoken_copy,
    hook: video.hook,
    body: video.body,
    cta: video.cta,
    duration: video.duration,
    seasonality: video.seasonality,
    usp: usps.map((u: any) => u.label).join(", ") || null,
    usps: usps.map((u: any) => u.label),
    videoUrl,
    actors: (video.video_actors || []).map((va: any) => ({ id: va.actors?.id, name: va.actors?.name, gender: va.actors?.gender, region: va.actors?.region, confidence: va.confidence })),
    createdAt: video.created_at,
  });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const candidates = ((video.analysis_data as any)?.candidates || []) as any[];
  for (const c of candidates) {
    if (c.photoIsTempDraft && c.photoStorageUrl) {
      await deleteFromStorage(supabase, c.photoStorageUrl);
    }
  }

  const { error } = await supabase.from("videos").delete().eq("id", id);
  if (error) {
    console.error("Delete video error:", error);
    return NextResponse.json({ error: "Failed to delete video" }, { status: 500 });
  }
  await deleteFromStorage(supabase, video.storage_url);

  return NextResponse.json({ success: true });
}
```

- [ ] **Step 5: Scrivere `[id]/url/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl } from "@/lib/storage";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("storage_url").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const videoUrl = await getSignedStorageUrl(supabase, video.storage_url);
  return NextResponse.json({ videoUrl });
}
```

- [ ] **Step 6: Scrivere `[id]/confirm/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-auth";
import { promoteDraftToActorPhoto, deleteFromStorage } from "@/lib/storage";

const VideoConfirmSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  spokenCopy: z.string().nullable().optional(),
  hook: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  cta: z.string().nullable().optional(),
  uspLabels: z.array(z.string().min(1)).min(1, "Almeno una USP richiesta"),
  seasonality: z.array(z.string()).default([]),
  actors: z
    .array(
      z.object({
        actorId: z.string().optional(),
        name: z.string().optional(),
        gender: z.string().nullable().optional(),
        region: z.string().nullable().optional(),
        confidence: z.number().optional(),
        embedding: z.array(z.number()).optional(),
        photoStorageUrl: z.string().optional(),
        photoIsTempDraft: z.boolean().optional(),
      })
    )
    .default([]),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const validation = VideoConfirmSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ errors: validation.error.flatten() }, { status: 400 });
  }
  const { name, description, spokenCopy, hook, body: bodyField, cta, uspLabels, seasonality, actors } = validation.data;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const { data: usps } = await supabase.from("usps").select("id").in("label", uspLabels);
  if (!usps || usps.length === 0) {
    return NextResponse.json({ error: `Nessuna USP trovata per: ${uspLabels.join(", ")}` }, { status: 400 });
  }

  await supabase
    .from("videos")
    .update({
      ...(name && name.trim() ? { name: name.trim() } : {}),
      description: description ?? null,
      spoken_copy: spokenCopy ?? null,
      hook: hook ?? null,
      body: bodyField ?? null,
      cta: cta ?? null,
      seasonality,
      status: "completed",
      analysis_data: null,
    })
    .eq("id", id);

  await supabase.from("video_usps").delete().eq("video_id", id);
  await supabase.from("video_usps").insert(usps.map((u) => ({ video_id: id, usp_id: u.id })));

  await supabase.from("video_actors").delete().eq("video_id", id);

  const allDrafts: string[] = ((video.analysis_data as any)?.candidates || [])
    .filter((c: any) => c.photoIsTempDraft && c.photoStorageUrl)
    .map((c: any) => c.photoStorageUrl);
  const draftsToKeep = new Set<string>();

  for (const a of actors ?? []) {
    let actorId: string;

    if (a.actorId) {
      actorId = a.actorId;
      const updates: any = {};
      if (a.name) updates.name = a.name.trim();
      if (a.gender !== undefined) updates.gender = a.gender === "?" || !a.gender ? null : a.gender;
      if (a.region !== undefined) updates.region = a.region || null;
      if (Object.keys(updates).length > 0) {
        await supabase.from("actors").update(updates).eq("id", actorId);
      }
    } else {
      let photoUrl: string | null = null;
      if (a.photoStorageUrl) {
        if (a.photoIsTempDraft) {
          photoUrl = await promoteDraftToActorPhoto(supabase, a.photoStorageUrl, a.name || "actor");
          draftsToKeep.add(a.photoStorageUrl);
        } else {
          photoUrl = a.photoStorageUrl;
        }
      }
      const { data: created } = await supabase
        .from("actors")
        .insert({
          name: a.name || "Senza nome",
          gender: a.gender === "?" || !a.gender ? null : a.gender,
          region: a.region || null,
          photo_url: photoUrl,
          face_embedding: Array.isArray(a.embedding) ? a.embedding : [],
        })
        .select()
        .single();
      actorId = created!.id;
    }

    await supabase.from("video_actors").insert({ video_id: id, actor_id: actorId, confidence: a.confidence ?? 0.9 });
  }

  for (const draftKey of allDrafts) {
    if (!draftsToKeep.has(draftKey)) {
      await deleteFromStorage(supabase, draftKey);
    }
  }

  return NextResponse.json({ success: true });
}
```

- [ ] **Step 7: Scrivere `[id]/cancel-analysis/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data, error } = await supabase
    .from("videos")
    .update({ status: "analysis_failed", analysis_data: { error: "Interrotta dall'utente" } })
    .eq("id", id)
    .eq("status", "analyzing")
    .select();

  if (error) {
    console.error("Cancel analysis error:", error);
    return NextResponse.json({ error: "Failed to cancel analysis" }, { status: 500 });
  }

  return NextResponse.json({ success: true, changed: data?.length ?? 0 });
}
```

- [ ] **Step 8: Scrivere `[id]/retry-analysis/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { after } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { triggerAnalysis } from "@/lib/video/trigger-analysis";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  await supabase.from("videos").update({ status: "analyzing", analysis_data: null }).eq("id", id);
  after(() => triggerAnalysis(supabase, id, video.storage_url));

  return NextResponse.json({ success: true, status: "analyzing" });
}
```

- [ ] **Step 9: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 10: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/app/api/videos/
git commit -m "feat(web): port videos routes (upload, analysis, confirm, CRUD) to Next.js with after()"
```

---

## Task 9: `POST /api/meta/campaign-link/:fbCampaignId/link-by-fb-video`

**Files:**
- Create: `web/src/app/api/meta/campaign-link/[fbCampaignId]/link-by-fb-video/route.ts`

Nota: ultimo endpoint di `meta.ts` rimasto da portare (rimandato dalla Fase 3c perché dipende dalla pipeline video appena portata).

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, getAdvideosMap } from "@/lib/meta-helpers";
import { createFingerprint, uploadToStorage, getSignedStorageUrl } from "@/lib/storage";
import { findDuplicateVideo, computeAllSignatures } from "@/lib/video/deduplication";
import { triggerAnalysis } from "@/lib/video/trigger-analysis";

async function downloadVideoBuffer(url: string): Promise<Buffer> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download MP4 fallito: HTTP ${resp.status}`);
  const ab = await resp.arrayBuffer();
  return Buffer.from(ab);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ fbCampaignId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { fbCampaignId } = await params;

  if (!/^\d+$/.test(fbCampaignId)) {
    return NextResponse.json({ error: "fbCampaignId non valido" }, { status: 400 });
  }

  const body = await req.json();
  const { fbVideoId, principalFbAdId, skipDedup } = body || {};
  if (!fbVideoId || !principalFbAdId) {
    return NextResponse.json({ error: "fbVideoId e principalFbAdId richiesti" }, { status: 400 });
  }

  const { data: link } = await supabase
    .from("meta_campaign_links")
    .select("*, clients(*)")
    .eq("fb_campaign_id", fbCampaignId)
    .single();

  if (!link) {
    return NextResponse.json({ error: "Campagna non ancora sincronizzata col DB (riapri la scheda cliente)" }, { status: 404 });
  }

  let video: any = null;
  let matchSource: "metaFbVideoId" | "fingerprint" | "audioFingerprint" | "faceSignature" | "import" = "metaFbVideoId";

  const { data: existingByFbId } = await supabase.from("videos").select("*").eq("meta_fb_video_id", String(fbVideoId)).maybeSingle();
  video = existingByFbId;

  if (!video) {
    const tokenOrError = await requireMetaToken(supabase);
    if (tokenOrError instanceof NextResponse) return tokenOrError;
    const token = tokenOrError;

    const adAccountId = link.clients?.meta_ad_account_id;
    if (!adAccountId) {
      return NextResponse.json({ error: "Configurazione Facebook mancante (ad account)" }, { status: 503 });
    }
    const advideosMap = await getAdvideosMap(adAccountId, token);
    const info = advideosMap.get(String(fbVideoId));
    const sourceUrl = info?.source || null;
    if (!sourceUrl) {
      return NextResponse.json(
        { error: "Video non disponibile in /advideos (potrebbe essere un Reel sponsorizzato non scaricabile via API)." },
        { status: 404 }
      );
    }

    let buf: Buffer;
    try {
      buf = await downloadVideoBuffer(sourceUrl);
    } catch (e) {
      return NextResponse.json({ error: `Download da Facebook fallito: ${e instanceof Error ? e.message : "errore"}` }, { status: 502 });
    }

    const byteFingerprint = createFingerprint(buf);

    if (!skipDedup) {
      const dup = await findDuplicateVideo(supabase, byteFingerprint, buf);
      if (dup) {
        const { data: suggested } = await supabase.from("videos").select("*").eq("id", dup.videoId).single();
        let suggestedVideoUrl: string | null = null;
        if (suggested) {
          try {
            suggestedVideoUrl = await getSignedStorageUrl(supabase, suggested.storage_url);
          } catch {}
        }
        return NextResponse.json(
          {
            needsConfirmation: true,
            suggestedVideoId: dup.videoId,
            suggestedVideoName: dup.videoName,
            suggestedVideoUrl,
            fbVideoSourceUrl: sourceUrl,
            source: dup.source,
            confidence: dup.confidence,
            message: `Sembra duplicato di "${dup.videoName}".`,
          },
          { status: 409 }
        );
      }
    }

    const { data: principalAdRecord } = await supabase.from("meta_ad_links").select("fb_ad_name").eq("fb_ad_id", String(principalFbAdId)).maybeSingle();
    const defaultName = principalAdRecord?.fb_ad_name || `FB Ad ${principalFbAdId}`;
    const storagePath = `videos/${Date.now()}-${defaultName}.mp4`;
    const storageUrl = await uploadToStorage(supabase, storagePath, buf, "video/mp4");
    const sigs = await computeAllSignatures(buf);

    const { data: newVideo } = await supabase
      .from("videos")
      .insert({ name: defaultName, fingerprint: byteFingerprint, storage_url: storageUrl, duration: sigs.durationSec > 0 ? sigs.durationSec : 0 })
      .select()
      .single();

    const { data: updatedVideo } = await supabase
      .from("videos")
      .update({
        meta_fb_video_id: String(fbVideoId),
        audio_fingerprint: sigs.audioFingerprint,
        audio_fingerprint_tail: sigs.audioFingerprintTail,
        face_signature: sigs.faceSignature.length > 0 ? sigs.faceSignature : null,
        face_signatures: sigs.faceSignatures.length > 0 ? sigs.faceSignatures : null,
        face_count: sigs.faceCount,
      })
      .eq("id", newVideo!.id)
      .select()
      .single();

    video = updatedVideo;
    triggerAnalysis(supabase, video.id, storageUrl).catch((err) => {
      console.error(`Gemini analysis trigger failed for ${video.id}:`, err);
    });
    matchSource = "import";
  }

  const { data: updated } = await supabase
    .from("meta_campaign_links")
    .update({ status: "linked", video_id: video.id, principal_fb_ad_id: String(principalFbAdId), decided_at: new Date().toISOString() })
    .eq("fb_campaign_id", fbCampaignId)
    .select()
    .single();

  return NextResponse.json({
    fbCampaignId: updated.fb_campaign_id,
    status: updated.status,
    videoId: updated.video_id,
    videoName: video.name,
    principalFbAdId: updated.principal_fb_ad_id,
    matchSource,
    isNewImport: matchSource === "import",
  });
}
```

Nota: qui `triggerAnalysis` NON è avvolto in `after()` perché questo endpoint non ritorna subito — la response finale include già l'esito del link, quindi il fire-and-forget dopo l'`insert` iniziale user Prisma-style non blocca la risposta ma può essere interrotto su Vercel se la function termina subito dopo il `return`. Per correttezza, avvolgere anche questa chiamata in `after()`:

- [ ] **Step 2: Correggere con `after()`**

Sostituire il blocco:
```typescript
    video = updatedVideo;
    triggerAnalysis(supabase, video.id, storageUrl).catch((err) => {
      console.error(`Gemini analysis trigger failed for ${video.id}:`, err);
    });
    matchSource = "import";
```

con:
```typescript
    video = updatedVideo;
    const videoForAnalysis = video;
    after(() =>
      triggerAnalysis(supabase, videoForAnalysis.id, storageUrl).catch((err) => {
        console.error(`Gemini analysis trigger failed for ${videoForAnalysis.id}:`, err);
      })
    );
    matchSource = "import";
```

E aggiungere l'import in cima al file:
```typescript
import { after } from "next/server";
```

- [ ] **Step 3: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add "web/src/app/api/meta/campaign-link/[fbCampaignId]/link-by-fb-video/route.ts"
git commit -m "feat(web): port link-by-fb-video (download, dedup, import, analysis) to Next.js"
```

---

## Task 10: `vercel.json` — durata function estesa e bundling modelli facciali

**Files:**
- Modify: `web/vercel.json`

- [ ] **Step 1: Aggiornare la configurazione**

```json
{
  "framework": "nextjs",
  "functions": {
    "src/app/api/videos/upload/route.ts": {
      "maxDuration": 300
    },
    "src/app/api/videos/[id]/retry-analysis/route.ts": {
      "maxDuration": 300
    },
    "src/app/api/meta/campaign-link/[fbCampaignId]/link-by-fb-video/route.ts": {
      "maxDuration": 300
    }
  }
}
```

Nota: `maxDuration: 300` (5 minuti) richiede piano Vercel Pro. I modelli facciali (`src/face-models/`) sono già dentro `src/`, quindi Next.js li include automaticamente nel bundle della function via file tracing — non serve `includeFiles` esplicito.

- [ ] **Step 2: Verificare che sia JSON valido**

```bash
python3 -c "import json; json.load(open('/Users/sebastiano/Desktop/edilflow-creative/web/vercel.json')); print('OK')"
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/vercel.json
git commit -m "feat(web): extend function duration for video pipeline endpoints"
```

---

## Task 11: Verifica finale (build + test empirico pipeline facciale)

**Files:**
- Nessuno (solo verifica)

- [ ] **Step 1: Build di produzione**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run build 2>&1 | tail -60
```

Expected: build completata senza errori, tutte le route `/api/videos/*`, `/api/actors/*`, `/api/hooks/*`, `/api/meta/campaign-link/[fbCampaignId]/link-by-fb-video` elencate.

- [ ] **Step 2 (gate esplicito — richiede conferma utente prima di eseguire): Test empirico della pipeline facciale WASM**

Questo step scarica un video reale (da Facebook o dalla libreria già migrata) e verifica che `detectActorCandidates`/`computeVideoFaceCentroids` producano risultati sensati con il backend WASM. È l'unico modo per validare che la sostituzione di `tf.node` con `jpeg-js` + WASM non abbia introdotto regressioni di accuratezza.

Non eseguire senza conferma esplicita, dato che richiede scaricare un file video reale (dati di produzione).

```typescript
// Script temporaneo, da eseguire con: npx tsx scripts/test-face-recognition.ts
import { detectActorCandidates } from "../web/src/lib/video/face-recognition";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

async function main() {
  const videoUrl = process.argv[2]; // URL di un video reale già in Supabase Storage o pubblico
  const candidates = await detectActorCandidates(supabase, videoUrl, "test");
  console.log(JSON.stringify(candidates.map(c => ({ isNew: c.isNew, presencePercent: c.presencePercent, framesCount: c.framesCount })), null, 2));
}
main();
```

Expected: il numero di candidati e le percentuali di presenza sono coerenti con quanto ci si aspetterebbe guardando il video (es. un video con 2 persone → 2 candidati con presenza ragionevole, non 20 cluster spuri o 0 rilevamenti).

- [ ] **Step 3: Documentare l'esito**

Se il test empirico rivela problemi di accuratezza (troppi/pochi cluster, embedding inconsistenti), va aperta una nuova iterazione mirata su `web/src/lib/video/face-recognition.ts` prima di considerare la Fase 4 pienamente affidabile in produzione — non bloccante per il resto della migrazione (Fase 5 può procedere in parallelo), ma da tracciare esplicitamente.

## Verification Checklist

- [ ] `npx tsc --noEmit` pulito in `web/`
- [ ] `npm run build` completa senza errori
- [ ] Tutte le route video/actors/hooks/link-by-fb-video registrate
- [ ] `vercel.json` valido con `maxDuration` esteso sugli endpoint pesanti
- [ ] Test empirico pipeline facciale eseguito (dopo conferma utente) e documentato
- [ ] Nessuna modifica a `backend/`, `frontend/`, `docker-compose.yml`
