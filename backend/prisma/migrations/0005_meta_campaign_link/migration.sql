-- La decisione utente passa da livello AD a livello CAMPAGNA.
-- Aggiungo MetaCampaignLink (nuova tabella) e semplifico MetaAdLink (tracking puro).

-- 1) Drop FK e colonne "decisione" da MetaAdLink (status/videoId/linkedAt)
ALTER TABLE "MetaAdLink" DROP CONSTRAINT IF EXISTS "MetaAdLink_videoId_fkey";
DROP INDEX IF EXISTS "MetaAdLink_clientId_status_idx";
ALTER TABLE "MetaAdLink" DROP COLUMN IF EXISTS "videoId";
ALTER TABLE "MetaAdLink" DROP COLUMN IF EXISTS "status";
ALTER TABLE "MetaAdLink" DROP COLUMN IF EXISTS "linkedAt";
CREATE INDEX "MetaAdLink_clientId_idx" ON "MetaAdLink"("clientId");
CREATE INDEX "MetaAdLink_fbCampaignId_idx" ON "MetaAdLink"("fbCampaignId");

-- 2) Nuova tabella MetaCampaignLink (decisione campagna)
CREATE TABLE "MetaCampaignLink" (
    "id"              TEXT NOT NULL,
    "fbCampaignId"    TEXT NOT NULL,
    "fbCampaignName"  TEXT NOT NULL,
    "clientId"        TEXT NOT NULL,
    "videoId"         TEXT,
    "principalFbAdId" TEXT,
    "status"          TEXT NOT NULL DEFAULT 'pending',
    "firstSeenAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt"       TIMESTAMP(3),
    CONSTRAINT "MetaCampaignLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MetaCampaignLink_fbCampaignId_key" ON "MetaCampaignLink"("fbCampaignId");
CREATE INDEX "MetaCampaignLink_clientId_status_idx" ON "MetaCampaignLink"("clientId", "status");

ALTER TABLE "MetaCampaignLink"
  ADD CONSTRAINT "MetaCampaignLink_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MetaCampaignLink"
  ADD CONSTRAINT "MetaCampaignLink_videoId_fkey"
  FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE SET NULL ON UPDATE CASCADE;
