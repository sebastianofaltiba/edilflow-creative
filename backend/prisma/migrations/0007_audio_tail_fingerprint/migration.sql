-- Aggiunge audioFingerprintTail: hash audio degli ultimi 10 secondi.
-- Spesso il finale/CTA del video resta identico anche quando l'intro o
-- altri frame del file differiscono.
ALTER TABLE "Video" ADD COLUMN IF NOT EXISTS "audioFingerprintTail" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Video_audioFingerprintTail_key" ON "Video"("audioFingerprintTail");
