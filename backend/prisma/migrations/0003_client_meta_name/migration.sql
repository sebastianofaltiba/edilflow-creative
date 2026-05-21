-- Aggiunge il nome cache dell'ad account FB collegato (evita ri-fetch)
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "metaAdAccountName" TEXT;
