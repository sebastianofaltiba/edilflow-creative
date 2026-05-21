-- CreateTable
CREATE TABLE "Video" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "spokenCopy" TEXT,
    "hook" TEXT,
    "body" TEXT,
    "cta" TEXT,
    "fingerprint" TEXT NOT NULL,
    "duration" INTEGER NOT NULL,
    "storageUrl" TEXT NOT NULL,
    "uspId" TEXT,
    "seasonality" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'analyzing',
    "analysisData" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Video_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Actor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gender" TEXT,
    "faceEmbedding" DOUBLE PRECISION[],
    "region" TEXT,
    "photoUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Actor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoActor" (
    "videoId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION,

    CONSTRAINT "VideoActor_pkey" PRIMARY KEY ("videoId","actorId")
);

-- CreateTable
CREATE TABLE "USP" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "USP_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Client" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metaAdAccountId" TEXT NOT NULL,
    "geoZoneId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Client_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GeoZone" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radiusKm" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "GeoZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoClient" (
    "videoId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,

    CONSTRAINT "VideoClient_pkey" PRIMARY KEY ("videoId","clientId")
);

-- CreateTable
CREATE TABLE "KPI" (
    "id" TEXT NOT NULL,
    "videoId" TEXT,
    "clientId" TEXT,
    "actorId" TEXT,
    "uspId" TEXT,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "ctr" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "spend" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dateRange" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KPI_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Video_fingerprint_key" ON "Video"("fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "USP_label_key" ON "USP"("label");

-- CreateIndex
CREATE UNIQUE INDEX "Client_metaAdAccountId_key" ON "Client"("metaAdAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "GeoZone_label_key" ON "GeoZone"("label");

-- AddForeignKey
ALTER TABLE "Video" ADD CONSTRAINT "Video_uspId_fkey" FOREIGN KEY ("uspId") REFERENCES "USP"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoActor" ADD CONSTRAINT "VideoActor_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoActor" ADD CONSTRAINT "VideoActor_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Client" ADD CONSTRAINT "Client_geoZoneId_fkey" FOREIGN KEY ("geoZoneId") REFERENCES "GeoZone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoClient" ADD CONSTRAINT "VideoClient_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoClient" ADD CONSTRAINT "VideoClient_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KPI" ADD CONSTRAINT "KPI_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "Video"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KPI" ADD CONSTRAINT "KPI_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KPI" ADD CONSTRAINT "KPI_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KPI" ADD CONSTRAINT "KPI_uspId_fkey" FOREIGN KEY ("uspId") REFERENCES "USP"("id") ON DELETE SET NULL ON UPDATE CASCADE;

