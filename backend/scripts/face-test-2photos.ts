// Step 2 — confronta 2 foto: estrae embedding e calcola similarity
//
// Uso: npx tsx face-test-2photos.ts <attoreA_id_o_nome> <attoreB_id_o_nome>
// oppure: npx tsx face-test-2photos.ts <pathFile1> <pathFile2>
//
// Cosine similarity: 1.0 = identico, 0.0 = totalmente diverso
// Euclidean distance (face-api default): 0 = identico, >0.6 tipicamente persona diversa

// Polyfill per tfjs-node 4.x su Node 22+ (util.isNullOrUndefined ecc. rimossi).
// Devo passare per createRequire perché in ESM il modulo util è "non extensible".
import { createRequire as _cr } from "module";
const _utilNS: any = _cr(import.meta.url)("util");
if (!_utilNS.isNullOrUndefined) _utilNS.isNullOrUndefined = (v: any) => v === null || v === undefined;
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
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import fetch from "node-fetch";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_PATH = path.join(__dirname, "..", "face-models");

const prisma = new PrismaClient();

async function loadModels() {
  await tf.ready();
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
}

async function loadImageBuffer(arg: string): Promise<{ buffer: Buffer; label: string }> {
  // Se è un path file locale
  if (fs.existsSync(arg)) {
    return { buffer: fs.readFileSync(arg), label: path.basename(arg) };
  }
  // Altrimenti cerco nel DB per nome (case-insensitive contains)
  const actor = await prisma.actor.findFirst({
    where: { name: { contains: arg, mode: "insensitive" } },
  });
  if (!actor) throw new Error(`Nessun attore trovato per "${arg}"`);
  if (!actor.photoUrl) throw new Error(`L'attore "${actor.name}" non ha foto`);
  const url = await getPresignedUrl(actor.photoUrl);
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download foto fallito: ${resp.status}`);
  const buffer = Buffer.from(await resp.arrayBuffer());
  return { buffer, label: actor.name };
}

async function getEmbedding(buffer: Buffer, label: string): Promise<Float32Array> {
  // Decodifica immagine come Tensor3D
  const tensor = tf.node.decodeImage(buffer, 3) as tf.Tensor3D;
  try {
    const detection = await faceapi
      .detectSingleFace(tensor as any)
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (!detection) throw new Error(`Nessun volto trovato in "${label}"`);
    return detection.descriptor;
  } finally {
    tensor.dispose();
  }
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function euclideanDistance(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s);
}

async function main() {
  const argA = process.argv[2];
  const argB = process.argv[3];
  if (!argA || !argB) {
    console.error("Uso: npx tsx face-test-2photos.ts <attoreA> <attoreB>");
    process.exit(1);
  }

  console.log("⏳ Carico modelli...");
  await loadModels();
  console.log("✓ Modelli pronti");

  console.log(`\n📷 Foto A: ${argA}`);
  const a = await loadImageBuffer(argA);
  console.log(`   Trovata: "${a.label}" (${(a.buffer.length / 1024).toFixed(1)} KB)`);
  const embA = await getEmbedding(a.buffer, a.label);
  console.log(`   Embedding estratto (${embA.length} dim)`);

  console.log(`\n📷 Foto B: ${argB}`);
  const b = await loadImageBuffer(argB);
  console.log(`   Trovata: "${b.label}" (${(b.buffer.length / 1024).toFixed(1)} KB)`);
  const embB = await getEmbedding(b.buffer, b.label);
  console.log(`   Embedding estratto (${embB.length} dim)`);

  const cos = cosineSimilarity(embA, embB);
  const dist = euclideanDistance(embA, embB);

  console.log(`\n📊 Risultato confronto "${a.label}" vs "${b.label}":`);
  console.log(`   Cosine similarity:   ${cos.toFixed(4)}  (1.0 = identico)`);
  console.log(`   Euclidean distance:  ${dist.toFixed(4)}  (0 = identico, >0.6 = diverso)`);

  const isMatch = dist < 0.6;
  console.log(`\n🎯 Verdetto: ${isMatch ? "✅ STESSA PERSONA" : "❌ PERSONE DIVERSE"}  (soglia distanza < 0.6)`);

  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("❌", err.message);
  await prisma.$disconnect();
  process.exit(1);
});
