/**
 * Backfill: calcola audioFingerprint + faceSignature per tutti i Video gia' in libreria
 * che non li hanno ancora. Eseguibile sicuramente piu' volte (idempotente).
 *
 * USO:
 *   cd backend && npx tsx scripts/backfill-video-signatures.ts
 */
// dotenv non e' nelle deps; il backend si aspetta gia' le env caricate dall'ambiente.
// Carichiamo .env manualmente leggendo il file.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const __dirname_ = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname_, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)\s*=\s*"?(.*?)"?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
import prisma from "../src/prisma.js";
import { getPresignedUrl } from "../src/services/VideoService.js";
import { computeAllSignatures } from "../src/services/VideoDeduplicationService.js";

async function main() {
  const videos = await prisma.video.findMany({
    where: {
      OR: [
        { audioFingerprint: null },
        { audioFingerprintTail: null },
        { faceCount: 0 },
      ],
    },
    select: { id: true, name: true, storageUrl: true, audioFingerprint: true, audioFingerprintTail: true, faceCount: true },
  });
  console.log(`Trovati ${videos.length} video da processare\n`);

  let ok = 0, skipped = 0, failed = 0;
  for (let i = 0; i < videos.length; i++) {
    const v = videos[i];
    process.stdout.write(`[${i + 1}/${videos.length}] ${v.name} ... `);

    try {
      // Scarica dal MinIO via presigned URL
      const url = await getPresignedUrl(v.storageUrl);
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`Download HTTP ${resp.status}`);
      const buf = Buffer.from(await resp.arrayBuffer());

      const sigs = await computeAllSignatures(buf);

      // Verifica collisione audioFingerprint / audioFingerprintTail (potrebbero esistere su altro video)
      let audioFp = sigs.audioFingerprint;
      if (audioFp) {
        const existing = await prisma.video.findUnique({ where: { audioFingerprint: audioFp } });
        if (existing && existing.id !== v.id) {
          console.log(`  collisione audioFingerprint con "${existing.name}", non salvato`);
          audioFp = null;
        }
      }
      let audioFpTail = sigs.audioFingerprintTail;
      if (audioFpTail) {
        const existing = await prisma.video.findUnique({ where: { audioFingerprintTail: audioFpTail } });
        if (existing && existing.id !== v.id) {
          console.log(`  collisione audioFingerprintTail con "${existing.name}", non salvato`);
          audioFpTail = null;
        }
      }

      await prisma.video.update({
        where: { id: v.id },
        data: {
          audioFingerprint: audioFp,
          audioFingerprintTail: audioFpTail,
          faceSignature: sigs.faceSignature,
          faceSignatures: sigs.faceSignatures.length > 0 ? sigs.faceSignatures : undefined,
          faceCount: sigs.faceCount,
          ...(sigs.durationSec > 0 ? { duration: sigs.durationSec } : {}),
        },
      });
      console.log(`✓ audio=${audioFp?"y":"n"}, tail=${audioFpTail?"y":"n"}, faces=${sigs.faceCount}, dur=${sigs.durationSec}s`);
      ok += 1;
    } catch (e) {
      console.log(`✗ ${e instanceof Error ? e.message : e}`);
      failed += 1;
    }
  }

  console.log(`\n--- Riepilogo: ${ok} OK, ${skipped} skipped, ${failed} failed ---`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
