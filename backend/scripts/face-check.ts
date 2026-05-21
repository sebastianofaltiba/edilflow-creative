// Step 1 — verifica che face-api carichi correttamente i modelli
import * as tf from "@tensorflow/tfjs-node";
import * as faceapi from "@vladmandic/face-api";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_PATH = path.join(__dirname, "..", "face-models");

async function main() {
  console.log("⏳ Inizializzo TensorFlow backend...");
  await tf.ready();
  console.log(`✓ TF backend: ${tf.getBackend()}`);

  console.log("⏳ Carico modelli da:", MODELS_PATH);
  await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
  console.log("✓ SSD MobileNet (face detection)");
  await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
  console.log("✓ Face Landmark 68");
  await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
  console.log("✓ Face Recognition (embedding)");

  console.log("\n🎉 Tutto pronto. face-api inizializzato correttamente.");
  process.exit(0);
}

main().catch((err) => {
  console.error("❌ ERRORE:", err);
  process.exit(1);
});
