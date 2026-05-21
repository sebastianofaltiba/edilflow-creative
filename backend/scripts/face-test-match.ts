// Step 4 — Matching cluster di volti del video contro attori del DB
//
// Uso: npx tsx face-test-match.ts <parte_nome_video>
//
// 1) Pre-calcola embedding per ogni attore del DB (dalla sua foto MinIO)
// 2) Estrae frame dal video (1 ogni 2s), rileva volti, clusterizza
// 3) Per ogni cluster filtrato (presenza ≥10%), cerca il match più vicino nel DB
// 4) Riporta: nome attore (con distanza) oppure "volto sconosciuto"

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

const MATCH_THRESHOLD = 0.45;
const MIN_CLUSTER_PRESENCE = 0.10; // 10% dei frame
const FRAMES_PER_SECOND = 0.5;     // 1 frame ogni 2 secondi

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

function meanVec(vectors: Float32Array[]): Float32Array {
  const dim = vectors[0].length;
  const result = new Float32Array(dim);
  for (const v of vectors) for (let i = 0; i < dim; i++) result[i] += v[i];
  for (let i = 0; i < dim; i++) result[i] /= vectors.length;
  return result;
}

async function detectSingleFaceEmbedding(buffer: Buffer): Promise<Float32Array | null> {
  const tensor = tf.node.decodeImage(buffer, 3) as tf.Tensor3D;
  try {
    const detection = await faceapi
      .detectSingleFace(tensor as any)
      .withFaceLandmarks()
      .withFaceDescriptor();
    return detection?.descriptor ?? null;
  } finally {
    tensor.dispose();
  }
}

interface DbActorEmbedding {
  id: string;
  name: string;
  embedding: Float32Array;
}

async function precomputeDbEmbeddings(): Promise<DbActorEmbedding[]> {
  const actors = await prisma.actor.findMany({ where: { photoUrl: { not: null } } });
  const out: DbActorEmbedding[] = [];
  for (const a of actors) {
    try {
      const url = await getPresignedUrl(a.photoUrl!);
      const r = await fetch(url);
      if (!r.ok) { console.warn(`   ⚠️ foto non scaricabile per ${a.name}`); continue; }
      const buf = Buffer.from(await r.arrayBuffer());
      const emb = await detectSingleFaceEmbedding(buf);
      if (!emb) { console.warn(`   ⚠️ nessun volto rilevato nella foto di ${a.name}`); continue; }
      out.push({ id: a.id, name: a.name, embedding: emb });
    } catch (e: any) {
      console.warn(`   ⚠️ errore su ${a.name}: ${e.message}`);
    }
  }
  return out;
}

interface FaceDetection {
  frameIdx: number;
  timestamp: number;
  descriptor: Float32Array;
}

interface Cluster {
  id: number;
  centroid: Float32Array;
  members: FaceDetection[];
}

async function detectVideoClusters(videoPath: string): Promise<{ clusters: Cluster[]; totalFrames: number }> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-match-"));
  try {
    await runFfmpeg([
      "-i", videoPath,
      "-vf", `fps=${FRAMES_PER_SECOND}`,
      "-q:v", "2",
      path.join(tmpDir, "frame-%04d.jpg"),
    ]);
    const frames = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".jpg")).sort();
    const detections: FaceDetection[] = [];
    for (let i = 0; i < frames.length; i++) {
      const buf = fs.readFileSync(path.join(tmpDir, frames[i]));
      const tensor = tf.node.decodeImage(buf, 3) as tf.Tensor3D;
      try {
        const results = await faceapi
          .detectAllFaces(tensor as any)
          .withFaceLandmarks()
          .withFaceDescriptors();
        const timestamp = i / FRAMES_PER_SECOND;
        for (const r of results) {
          detections.push({ frameIdx: i, timestamp, descriptor: r.descriptor });
        }
      } finally {
        tensor.dispose();
      }
    }

    // Clustering greedy
    const clusters: Cluster[] = [];
    for (const det of detections) {
      let best: { c: Cluster; d: number } | null = null;
      for (const c of clusters) {
        const d = euclidean(det.descriptor, c.centroid);
        if (d < MATCH_THRESHOLD && (!best || d < best.d)) best = { c, d };
      }
      if (best) {
        best.c.members.push(det);
        best.c.centroid = meanVec(best.c.members.map((m) => m.descriptor));
      } else {
        clusters.push({ id: clusters.length + 1, centroid: det.descriptor, members: [det] });
      }
    }
    return { clusters, totalFrames: frames.length };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function matchClusterAgainstDb(
  cluster: Cluster,
  db: DbActorEmbedding[]
): { actor: DbActorEmbedding; distance: number } | { actor: null; distance: number } {
  let best: { actor: DbActorEmbedding; distance: number } | null = null;
  for (const a of db) {
    const d = euclidean(cluster.centroid, a.embedding);
    if (!best || d < best.distance) best = { actor: a, distance: d };
  }
  if (!best) return { actor: null, distance: Infinity };
  if (best.distance < MATCH_THRESHOLD) return best;
  return { actor: null, distance: best.distance };
}

async function main() {
  const query = process.argv[2];
  if (!query) {
    console.error("Uso: npx tsx face-test-match.ts <parte_nome_video>");
    process.exit(1);
  }

  const video = await prisma.video.findFirst({
    where: { name: { contains: query, mode: "insensitive" } },
  });
  if (!video) {
    console.error(`Nessun video trovato per "${query}"`);
    process.exit(1);
  }
  console.log(`📹 Video: "${video.name}" (${video.id})`);

  console.log("⏳ Carico modelli face-api...");
  await loadModels();
  console.log("✓ Modelli pronti");

  console.log("\n👥 Pre-calcolo embedding attori del DB...");
  const dbEmbeddings = await precomputeDbEmbeddings();
  console.log(`✓ ${dbEmbeddings.length} attori con embedding pronto: ${dbEmbeddings.map((e) => e.name).join(", ")}`);

  // Scarica video
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "face-vid-"));
  const videoPath = path.join(tmpDir, "video.mp4");
  console.log("\n📥 Scarico video da MinIO...");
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

  console.log(`\n🎞  Estraggo frame + detect + cluster (soglia ${MATCH_THRESHOLD})...`);
  const { clusters, totalFrames } = await detectVideoClusters(videoPath);
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(`✓ ${totalFrames} frame analizzati, ${clusters.length} cluster grezzi`);

  // Filtro presenza minima
  const minPresence = Math.max(1, Math.ceil(totalFrames * MIN_CLUSTER_PRESENCE));
  const kept = clusters.filter((c) => c.members.length >= minPresence)
    .sort((a, b) => b.members.length - a.members.length);
  const dropped = clusters.length - kept.length;
  console.log(`✓ ${kept.length} cluster dopo filtro presenza ≥${(MIN_CLUSTER_PRESENCE * 100).toFixed(0)}% (${dropped} brevi scartati)\n`);

  console.log(`📊 Risultato matching contro DB:\n`);
  for (const c of kept) {
    const pct = ((c.members.length / totalFrames) * 100).toFixed(0);
    const tMin = Math.min(...c.members.map((m) => m.timestamp));
    const tMax = Math.max(...c.members.map((m) => m.timestamp));
    const match = matchClusterAgainstDb(c, dbEmbeddings);
    const range = `${tMin.toFixed(1)}s→${tMax.toFixed(1)}s`;
    if (match.actor) {
      console.log(`   Cluster #${c.id}  presenza ${pct}% (${range})  →  ✅ MATCH: ${match.actor.name}  (distanza ${match.distance.toFixed(3)})`);
    } else {
      const d = Number.isFinite(match.distance) ? match.distance.toFixed(3) : "n/a";
      console.log(`   Cluster #${c.id}  presenza ${pct}% (${range})  →  ❓ volto sconosciuto  (distanza minima ${d})`);
    }
  }

  if (dropped > 0) {
    console.log(`\n   ${dropped} cluster con presenza <${(MIN_CLUSTER_PRESENCE * 100).toFixed(0)}% ignorati (filtrati come comparse brevi)`);
  }

  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("❌", err);
  await prisma.$disconnect();
  process.exit(1);
});
