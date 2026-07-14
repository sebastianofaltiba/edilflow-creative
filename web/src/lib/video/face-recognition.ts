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
// Vercel Hobby plan gives these functions 1 vCPU (no GPU) to run WASM face detection on —
// 3fps means 3 full SSD-MobileNet + landmark + recognition passes per second of video, which
// was pushing analysis past the route's time budget on real test videos. Lower sampling rate
// trades some temporal precision in actor-presence tracking for actually finishing in time.
export const FRAMES_PER_SECOND = 1;

let modelsLoaded = false;
let backendReady = false;

async function ensureModelsLoaded() {
  if (!backendReady) {
    console.log("⏳ [checkpoint] tf.setBackend(wasm)...");
    await tf.setBackend("wasm");
    console.log("⏳ [checkpoint] tf.ready()...");
    await tf.ready();
    backendReady = true;
    console.log("✓ [checkpoint] wasm backend ready");
  }
  if (modelsLoaded) return;
  console.log(`⏳ [checkpoint] loading face-api models from ${MODELS_PATH}...`);
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
  console.log("✓ [checkpoint] ssdMobilenetv1 loaded");
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
  console.log("✓ [checkpoint] faceLandmark68Net loaded");
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
  console.log("✓ [checkpoint] faceRecognitionNet loaded");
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
    console.log(`⏳ [checkpoint] fetching video from signed URL...`);
    const videoPath = path.join(tmpDir, "video.mp4");
    const resp = await fetch(videoUrl);
    if (!resp.ok) throw new Error(`Video fetch failed: ${resp.status}`);
    const arrayBuffer = await resp.arrayBuffer();
    fs.writeFileSync(videoPath, Buffer.from(arrayBuffer));
    console.log(`✓ [checkpoint] video downloaded (${arrayBuffer.byteLength} bytes)`);

    const framesDir = path.join(tmpDir, "frames");
    fs.mkdirSync(framesDir);
    console.log(`⏳ [checkpoint] spawning ffmpeg (${ffmpegPath})...`);
    await runFfmpeg(["-i", videoPath, "-vf", `fps=${FRAMES_PER_SECOND}`, "-q:v", "2", path.join(framesDir, "frame-%04d.jpg")]);
    console.log(`✓ [checkpoint] ffmpeg done`);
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
