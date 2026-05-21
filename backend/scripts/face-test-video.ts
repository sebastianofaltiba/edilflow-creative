// Step 3 — estrai frame da un video, trova volti, raggruppa per persona
//
// Uso: npx tsx face-test-video.ts <video_name_contains>
// Esempio: npx tsx face-test-video.ts "1.2 - Agos"
//
// Estrae 1 frame ogni 2 secondi, rileva i volti, calcola gli embedding,
// e raggruppa per cluster (stessa persona = stesso cluster).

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
import { PrismaClient } from "@prisma/client";
import { getPresignedUrl } from "../src/services/VideoService.js";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import os from "os";
import fetch from "node-fetch";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_PATH = path.join(__dirname, "..", "face-models");

// Soglia di "stessa persona" — più bassa = più rigoroso
const MATCH_THRESHOLD = 0.45;
const FRAMES_PER_SECOND = 0.5; // 1 frame ogni 2 secondi

const prisma = new PrismaClient();

async function loadModels() {
  await tf.ready();
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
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

function euclidean(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s);
}

function mean(vectors: Float32Array[]): Float32Array {
  const dim = vectors[0].length;
  const result = new Float32Array(dim);
  for (const v of vectors) for (let i = 0; i < dim; i++) result[i] += v[i];
  for (let i = 0; i < dim; i++) result[i] /= vectors.length;
  return result;
}

interface FaceDetection {
  frameIdx: number;
  timestamp: number; // secondi
  descriptor: Float32Array;
  box: { x: number; y: number; w: number; h: number };
}

interface Cluster {
  id: number;
  centroid: Float32Array;
  members: FaceDetection[];
}

async function main() {
  const query = process.argv[2];
  if (!query) {
    console.error("Uso: npx tsx face-test-video.ts <parte_nome_video>");
    process.exit(1);
  }

  const video = await prisma.video.findFirst({
    where: { name: { contains: query, mode: "insensitive" } },
  });
  if (!video) {
    console.error(`Nessun video trovato per "${query}"`);
    process.exit(1);
  }
  console.log(`📹 Video: "${video.name}" (id: ${video.id})`);

  console.log("⏳ Carico modelli face-api...");
  await loadModels();
  console.log("✓ Modelli pronti");

  // Scarica il video da MinIO in un file temporaneo
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-test-"));
  const videoPath = path.join(tmpDir, "video.mp4");
  const framesDir = path.join(tmpDir, "frames");
  fs.mkdirSync(framesDir);

  console.log("📥 Scarico video da MinIO...");
  const url = await getPresignedUrl(video.storageUrl);
  const resp = await fetch(url);
  const stream = fs.createWriteStream(videoPath);
  await new Promise<void>((res, rej) => {
    resp.body!.pipe(stream);
    stream.on("finish", () => res());
    stream.on("error", rej);
  });
  const sizeMB = (fs.statSync(videoPath).size / 1024 / 1024).toFixed(1);
  console.log(`✓ Scaricato (${sizeMB} MB)`);

  // Estrai frame con ffmpeg (1 ogni 2 secondi)
  console.log(`🎞  Estraggo frame (${FRAMES_PER_SECOND} fps)...`);
  await runFfmpeg([
    "-i", videoPath,
    "-vf", `fps=${FRAMES_PER_SECOND}`,
    "-q:v", "2",
    path.join(framesDir, "frame-%04d.jpg"),
  ]);
  const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith(".jpg")).sort();
  console.log(`✓ ${frames.length} frame estratti`);

  // Per ogni frame, detect e descriptor di tutti i volti
  console.log("🔍 Cerco volti in ogni frame...");
  const detections: FaceDetection[] = [];
  for (let i = 0; i < frames.length; i++) {
    const fp = path.join(framesDir, frames[i]);
    const buf = fs.readFileSync(fp);
    const tensor = tf.node.decodeImage(buf, 3) as tf.Tensor3D;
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
          box: { x: b.x, y: b.y, w: b.width, h: b.height },
        });
      }
    } finally {
      tensor.dispose();
    }
  }
  console.log(`✓ ${detections.length} volti rilevati in totale`);

  // Clustering greedy: per ogni volto, aggregalo al cluster esistente più vicino se < soglia, altrimenti nuovo cluster
  const clusters: Cluster[] = [];
  for (const det of detections) {
    let best: { cluster: Cluster; dist: number } | null = null;
    for (const c of clusters) {
      const d = euclidean(det.descriptor, c.centroid);
      if (d < MATCH_THRESHOLD && (!best || d < best.dist)) best = { cluster: c, dist: d };
    }
    if (best) {
      best.cluster.members.push(det);
      best.cluster.centroid = mean(best.cluster.members.map((m) => m.descriptor));
    } else {
      clusters.push({ id: clusters.length + 1, centroid: det.descriptor, members: [det] });
    }
  }

  // Ordina per numero di apparizioni
  clusters.sort((a, b) => b.members.length - a.members.length);

  console.log(`\n📊 Risultato — ${clusters.length} persone diverse trovate (soglia ${MATCH_THRESHOLD}):\n`);
  const totalFrames = frames.length;
  for (const c of clusters) {
    const pct = ((c.members.length / totalFrames) * 100).toFixed(0);
    const tMin = Math.min(...c.members.map((m) => m.timestamp));
    const tMax = Math.max(...c.members.map((m) => m.timestamp));
    const flag = pct === "0" || c.members.length < 3 ? " ⚠️ comparsa breve (filtrabile)" : "";
    console.log(
      `   Persona #${c.id}: presente in ${c.members.length}/${totalFrames} frame ` +
      `(${pct}%), da ${tMin.toFixed(1)}s a ${tMax.toFixed(1)}s${flag}`
    );
  }

  // Pulizia file temp
  fs.rmSync(tmpDir, { recursive: true, force: true });
  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("❌", err);
  await prisma.$disconnect();
  process.exit(1);
});
