-- Deduplicazione robusta a re-encoding e intro/finale diversi:
-- audioFingerprint cattura "stesso parlato/musica" anche se i primi 10 sec differiscono.
-- faceSignature(s) catturano "stessa/e persona/e" anche con bytes completamente diversi.

ALTER TABLE "Video" ADD COLUMN IF NOT EXISTS "audioFingerprint" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Video_audioFingerprint_key" ON "Video"("audioFingerprint");

ALTER TABLE "Video" ADD COLUMN IF NOT EXISTS "faceSignature" DOUBLE PRECISION[] DEFAULT '{}';
ALTER TABLE "Video" ADD COLUMN IF NOT EXISTS "faceSignatures" JSONB;
ALTER TABLE "Video" ADD COLUMN IF NOT EXISTS "faceCount" INTEGER NOT NULL DEFAULT 0;
