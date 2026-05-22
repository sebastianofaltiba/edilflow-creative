-- Anti-duplicato re-import: identifica univocamente i Video importati da Facebook
ALTER TABLE "Video" ADD COLUMN IF NOT EXISTS "metaFbVideoId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Video_metaFbVideoId_key" ON "Video"("metaFbVideoId");

-- Nuova tabella: collegamento tra un Ad FB e (eventualmente) un Video della libreria
CREATE TABLE "MetaAdLink" (
    "id"           TEXT NOT NULL,
    "fbAdId"       TEXT NOT NULL,
    "fbAdName"     TEXT NOT NULL,
    "fbAdsetId"    TEXT NOT NULL,
    "fbCampaignId" TEXT NOT NULL,
    "clientId"     TEXT NOT NULL,
    "videoId"      TEXT,
    "status"       TEXT NOT NULL DEFAULT 'pending',
    "firstSeenAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linkedAt"     TIMESTAMP(3),
    CONSTRAINT "MetaAdLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MetaAdLink_fbAdId_key" ON "MetaAdLink"("fbAdId");
CREATE INDEX "MetaAdLink_clientId_status_idx" ON "MetaAdLink"("clientId", "status");

ALTER TABLE "MetaAdLink"
  ADD CONSTRAINT "MetaAdLink_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MetaAdLink"
  ADD CONSTRAINT "MetaAdLink_videoId_fkey"
  FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE SET NULL ON UPDATE CASCADE;
