-- Aggiungi referente e indirizzo al modello Client
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "referente" TEXT;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "indirizzo" TEXT;

-- Rendi opzionali i campi FB (verranno usati con l'integrazione Meta Ads)
ALTER TABLE "Client" ALTER COLUMN "metaAdAccountId" DROP NOT NULL;
ALTER TABLE "Client" ALTER COLUMN "geoZoneId" DROP NOT NULL;
