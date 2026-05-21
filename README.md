# EdilFlow Creative

Video management e analisi automatica per campagne pubblicitarie nel settore edilizio.

## Architettura

```
edilflow-creative/
  backend/          Express + Prisma + PostgreSQL
    src/
      prisma.ts           Client DB condiviso
      app.ts              Setup Express + routes
      index.ts            Entry point server
      routes/
        videos.ts         CRUD video + upload + confirm review
        actors.ts         CRUD attori (con face embedding)
        usp.ts            CRUD Unique Selling Propositions
      services/
        VideoService.ts           MinIO storage (upload, presigned URL, delete)
        GeminiService.ts          Analisi video con Gemini (descrizione, USP, stagionalita)
        FaceRecognitionService.ts Face detection + clustering + matching attori
    prisma/
      schema.prisma       Schema DB
      seed.ts             Dati di esempio
    scripts/              Script di test standalone (face recognition)
    face-models/          Modelli face-api (SSD MobileNet, Landmark 68, Recognition)
  frontend/
    index.html            SPA completa (libreria video, upload, review, gestione attori/USP)
```

## Requisiti

- Node.js >= 18
- PostgreSQL
- MinIO (o qualsiasi S3-compatible)
- ffmpeg (per estrazione frame video)

## Setup

```bash
# 1. Database
createdb edilflow_dev

# 2. Backend
cd backend
cp .env.example .env   # configura DATABASE_URL, MINIO_*, GEMINI_API_KEY
npm install
npx prisma migrate deploy
npx prisma generate

# 3. (Opzionale) Seed dati di esempio
npm run prisma:seed

# 4. Modelli face recognition (scaricati una sola volta)
# I modelli vanno in backend/face-models/ (SSD MobileNet v1, Face Landmark 68, Face Recognition)

# 5. Avvio
npm run dev             # backend su http://localhost:3001
# Apri frontend/index.html nel browser
```

## Variabili d'ambiente

| Variabile | Descrizione | Default |
|-----------|-------------|---------|
| `DATABASE_URL` | Connection string PostgreSQL | - |
| `MINIO_ENDPOINT` | Endpoint MinIO/S3 | `http://localhost:9000` |
| `MINIO_ACCESS_KEY` | Access key MinIO | `minioadmin` |
| `MINIO_SECRET_KEY` | Secret key MinIO | `minioadmin` |
| `MINIO_BUCKET` | Bucket per video e foto | `edilflow-videos` |
| `GEMINI_API_KEY` | API key Google Gemini | - |
| `PORT` | Porta server Express | `3001` |

## Flusso di upload video

1. **Upload** - Il video viene caricato su MinIO, creato nel DB con status `analyzing`
2. **Face Recognition** - Estrazione frame (3fps), detect volti, clustering, match contro attori DB
3. **Analisi Gemini** - Descrizione dettagliata, hook/body/CTA, spoken copy, USP, stagionalita, gender/region candidati
4. **Review** (`pending_review`) - L'utente verifica e corregge i risultati dell'analisi
5. **Confirm** (`completed`) - I dati vengono salvati definitivamente, nuovi attori creati nel DB

## API Endpoints

| Metodo | Path | Descrizione |
|--------|------|-------------|
| `POST` | `/api/videos/upload` | Upload video (multipart) |
| `GET` | `/api/videos` | Lista tutti i video |
| `GET` | `/api/videos/:id` | Dettaglio video |
| `GET` | `/api/videos/:id/url` | Presigned URL per playback |
| `GET` | `/api/videos/analysis-status/:id` | Stato analisi + dati candidati |
| `POST` | `/api/videos/:id/confirm` | Conferma review |
| `POST` | `/api/videos/:id/retry-analysis` | Ripeti analisi fallita |
| `POST` | `/api/videos/:id/cancel-analysis` | Interrompi analisi per compilazione manuale |
| `DELETE` | `/api/videos/:id` | Elimina video (+ cleanup MinIO) |
| `GET` | `/api/actors` | Lista attori |
| `POST` | `/api/actors` | Crea attore (con foto + face embedding automatico) |
| `PUT` | `/api/actors/:id` | Aggiorna attore |
| `DELETE` | `/api/actors/:id` | Elimina attore (+ cleanup foto MinIO) |
| `GET` | `/api/usp` | Lista USP |
| `POST` | `/api/usp` | Crea USP |
| `PUT` | `/api/usp/:id` | Aggiorna USP |
| `DELETE` | `/api/usp/:id` | Elimina USP |
