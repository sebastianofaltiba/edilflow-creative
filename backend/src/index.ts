// Polyfill per tfjs-node 4.x su Node 22+ (util.is* deprecati e rimossi).
// Caricato PRIMA di qualunque import che usi tensorflow.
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

import app from "./app.js";
import prisma from "./prisma.js";
import { triggerAnalysis } from "./routes/videos.js";

const PORT = process.env.PORT || 3001;

const server = app.listen(PORT, async () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
  console.log(`📋 Health check: http://localhost:${PORT}/health`);
  console.log(`📹 Video upload: POST http://localhost:${PORT}/api/videos/upload`);

  // Auto-recovery DISABILITATO temporaneamente — può causare OOM su video grandi.
  // TODO: usare Gemini File API per evitare base64 in memoria.
  if (process.env.AUTO_RECOVER_STUCK === "1") {
    try {
      const stuck = await prisma.video.findMany({ where: { status: "analyzing" } });
      if (stuck.length > 0) {
        console.log(`🔄 Recovering ${stuck.length} video stuck in 'analyzing'...`);
        for (const v of stuck) {
          triggerAnalysis(v.id, v.storageUrl);
        }
      }
    } catch (err) {
      console.error("Auto-recovery failed:", err);
    }
  } else {
    const stuck = await prisma.video.count({ where: { status: "analyzing" } });
    if (stuck > 0) {
      console.log(`⚠️  ${stuck} video stuck in 'analyzing'. Set AUTO_RECOVER_STUCK=1 to retry.`);
    }
  }
});

process.on("SIGINT", () => {
  console.log("\n🛑 Shutting down gracefully...");
  server.close(() => {
    console.log("✓ Server closed");
    process.exit(0);
  });
});
