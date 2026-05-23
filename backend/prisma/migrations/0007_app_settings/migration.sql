-- Settings dell'app (chiave/valore). Usato per gestire META_ACCESS_TOKEN dal frontend.
CREATE TABLE "AppSetting" (
    "key"       TEXT NOT NULL,
    "value"     TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);
