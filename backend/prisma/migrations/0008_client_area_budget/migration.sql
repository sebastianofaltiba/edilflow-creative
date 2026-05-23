-- Raggio d'azione, budget giornaliero, e cache geocoding per ogni cliente.
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "raggioKm" INTEGER DEFAULT 30;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "budgetGiornaliero" DOUBLE PRECISION;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "latitude" DOUBLE PRECISION;
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "longitude" DOUBLE PRECISION;
