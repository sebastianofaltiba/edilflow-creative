# Architettura EdilFlow

> Documento di riferimento del progetto. Pensato per essere letto sia da uno **sviluppatore che entra nel team** (per orientarsi nel codice in 15 minuti), sia dal **boss** (per capire cosa fa il sistema, perché, e dove sta andando).
>
> Per la procedura di installazione e avvio vedi `README.md`. Per il brief originario vedi `EdilFlow_Creative_Brief.md`.

---

## 1. Cos'è EdilFlow

EdilFlow è una piattaforma interna per **gestire la libreria video creativi del settore edile** e prepararli al lancio su Facebook Ads. Risolve tre problemi concreti:

1. **Caos negli archivi video**: ogni creativo veniva salvato manualmente, senza metadati, con nomi inconsistenti. EdilFlow li analizza con AI e li cataloga automaticamente.
2. **Riconoscere gli attori nei video**: prima si faceva a memoria. Ora il sistema riconosce automaticamente i volti già visti in altri video grazie a un motore di face recognition addestrato sul database attori.
3. **Misurare cosa funziona davvero**: collegando ogni video al cliente, all'USP, all'attore e ai KPI di Meta Ads (in roadmap), si capisce quale combinazione genera risultati.

Lo strumento è usato dal team marketing per:
- Caricare nuovi creativi e farli analizzare in autonomia
- Mantenere ordine in **Libreria video**, **Attori**, **USP**, **Clienti**
- Preparare il terreno per l'integrazione **Facebook/Meta Ads API** (next step).

---

## 2. Stack tecnologico

| Layer | Tecnologia | Perché |
|---|---|---|
| Backend | **Node.js + Express + TypeScript** (ESM) | Veloce da iterare, tipizzato, standard del team |
| ORM | **Prisma** | Migrations versionate, client generato, type-safe |
| Database | **PostgreSQL** | Affidabile, JSON nativo per `analysisData` |
| Storage | **MinIO** (S3-compatibile) | Video e foto, presigned URL, self-hosted |
| AI video | **Google Gemini** (File API) | Analisi semantica del video (descrizione, hook, body, CTA) |
| Face recognition | **@vladmandic/face-api + tfjs-node** | SSD MobileNet + Face Landmark + Face Recognition, locale |
| Frame extraction | **ffmpeg** | 3 fps per face recognition |
| Validazione | **Zod** | Schema-based, errori chiari |
| Upload multipart | **Multer** (memory storage) | Limite 500MB video / 10MB foto |
| Frontend | **HTML + Tailwind CSS + Vanilla JS** (SPA single-file) | Zero build step, leggero, manutenibile |

Niente React/Vue: il frontend è un singolo `frontend/index.html` con tutta la logica inline. Scelta deliberata — l'app è interna, l'iterazione è veloce e non serve un framework.

---

## 3. Architettura ad alto livello

```
┌──────────────┐       HTTP (CORS dev: aperto)        ┌──────────────────────┐
│  FRONTEND    │ ───────────────────────────────────▶ │  EXPRESS BACKEND     │
│  index.html  │                                       │  src/app.ts          │
│  (vanilla)   │ ◀───────────────────────────────────  │  routes/services     │
└──────────────┘                                       └─────┬────────┬───────┘
                                                             │        │
                                          Prisma client      │        │  AWS SDK S3
                                                             ▼        ▼
                                                    ┌────────────┐  ┌─────────────┐
                                                    │ PostgreSQL │  │   MinIO     │
                                                    │  edilflow  │  │  video/foto │
                                                    │    _dev    │  │   bucket    │
                                                    └────────────┘  └─────────────┘
                                                          ▲
                                            (anche letto da)
                                                          │
                                                    ┌─────┴───────────────────┐
                                                    │  PIPELINE AI (async)    │
                                                    │                         │
                                                    │  ┌─────────────────┐    │
                                                    │  │ Gemini File API │    │
                                                    │  │ analisi video   │    │
                                                    │  └─────────────────┘    │
                                                    │  ┌─────────────────┐    │
                                                    │  │ Face recognition│    │
                                                    │  │ ffmpeg+face-api │    │
                                                    │  └─────────────────┘    │
                                                    └─────────────────────────┘
```

**Pattern chiave**: l'upload è **fire-and-forget**. Il client riceve subito `{status: "analyzing"}`, il backend lavora in background e il frontend fa polling su `/analysis-status/:id` ogni 2 secondi.

---

## 4. Flussi principali

### 4.1 Upload e analisi video

```
[User clicca "Carica video"]
        │
        ▼
[POST /api/videos/upload  (multipart, name + opzionali uspLabel/actorIds)]
        │
        ├─► hash SHA-256 → check duplicato (status 409 se esiste)
        │
        ├─► upload su MinIO chiave videos/{timestamp}-{filename}
        │
        ├─► crea record Video {status: "analyzing"}
        │
        ├─► RISPONDE SUBITO al client {id, status:"analyzing"}
        │
        └─► (background, non-bloccante) triggerAnalysis():
                │
                ├─► Gemini File API: upload + prompt strutturato
                │     ↓
                │   Restituisce description, hook, body, cta,
                │   spokenCopy, usp, seasonality, candidati attori
                │
                ├─► Face recognition pipeline (ffmpeg + face-api):
                │     ↓
                │   3 fps, detect+embed di tutti i volti,
                │   clustering greedy (threshold 0.45),
                │   match contro embedding già in DB,
                │   per i volti sconosciuti salva draft photo (drafts/)
                │
                └─► UPDATE Video: status="pending_review", analysisData=...
                     │
                     ▼
[Frontend polling]  GET /api/videos/analysis-status/:id  →  pending_review
                     │
                     ▼
[Modal REVIEW si apre] — utente vede dati pre-compilati, modifica, conferma
                     │
                     ▼
[POST /api/videos/:id/confirm]  →  promuove draft→actor, status="completed"
```

**Stati del Video** (campo `status` String):

| Stato | Cosa significa | Visibile dove |
|---|---|---|
| `analyzing` | Caricamento finito, AI sta lavorando | Widget upload + libreria (badge giallo) |
| `pending_review` | AI ha finito, serve conferma utente | Libreria con pallino rosso nav |
| `completed` | Confermato dall'utente, in libreria | Libreria principale |
| `analysis_failed` | Errore Gemini/face-recognition | Libreria con bottone "Retry" |

### 4.2 Pipeline face recognition

File: `backend/src/services/FaceRecognitionService.ts`.

```
input: file video da MinIO
        │
        ▼
ffmpeg estrae 3 frame/secondo in temp dir
        │
        ▼
per ogni frame: SSD MobileNet → bbox volti
                Face Landmark 68 → allineamento
                Face Recognition → embedding 128-dim
        │
        ▼
Clustering greedy: ogni nuovo embedding viene
confrontato con la media dei cluster esistenti.
- se distanza < FACE_MATCH_THRESHOLD (0.45) → entra nel cluster
- altrimenti → nuovo cluster
        │
        ▼
Filtro: scarta cluster con presenza < 3% dei frame
        e con meno di 2 frame totali
        │
        ▼
Per ogni cluster sopravvissuto:
  - confronta media embedding con tutti gli attori del DB
  - se match (distanza < 0.45) → suggerisce attore esistente
  - altrimenti → salva miglior frame come "draft photo" in drafts/{id}.jpg
                  → restituisce candidato "nuovo attore"
```

Costanti chiave (in `FaceRecognitionService.ts`):
- `FACE_MATCH_THRESHOLD = 0.45` (calibrato dopo i test Step 2: a 0.6 c'erano falsi positivi Sara/Chiara)
- `MIN_CLUSTER_PRESENCE = 0.03` (3% dei frame)
- `MIN_CLUSTER_FRAMES = 2`
- `FRAMES_PER_SECOND = 3`

### 4.3 Conferma — promozione draft

Le foto degli attori "nuovi" vengono salvate in `drafts/` durante l'analisi. Sono **temporanee**. Alla conferma:

- per ogni attore nuovo confermato → `promoteDraftToActorPhoto()` copia da `drafts/` a `actors/` e calcola embedding finale
- per ogni attore scartato → `deleteFile()` rimuove la draft photo
- al refresh/cancel-analysis → tutte le draft di quel video vengono pulite

---

## 5. Database (PostgreSQL via Prisma)

Schema completo in `backend/prisma/schema.prisma`. Sintesi delle entità:

```
USP  ◀──────────┐──────── Client (M-N via _ClientUSPs)
                │
                │ (un USP per video, opzionale)
                ▼
              Video ◀──┐──▶ Actor  (M-N via VideoActor, con confidence)
                       │
                       └──▶ Client (M-N via VideoClient)
                       │
                       └──▶ KPI    (1-N, metriche da Meta Ads)
                       │
                       └──▶ MetaCampaignLink (1-N, decisioni campagne FB)

Client ──▶ MetaAdLink (1-N, ads visti)
Client ──▶ MetaCampaignLink (1-N, decisioni campagne)
Client ──▶ GeoZone (N-1, opzionale)

AppSetting (key-value per config app, es. token Meta)
```

| Modello | Campi chiave | Note |
|---|---|---|
| **Video** | `name, description, spokenCopy, hook, body, cta, fingerprint, duration, storageUrl, uspId, seasonality[], status, analysisData (JSON), metaFbVideoId, audioFingerprint, audioFingerprintTail, faceSignature (Float[128]), faceSignatures (JSON), faceCount` | `fingerprint` SHA-256 unique → anti-duplicato. `metaFbVideoId` per match istantaneo con FB. `audioFingerprint`/`Tail` per dedup audio. `faceSignature` per dedup volti. |
| **Actor** | `name, gender, region, photoUrl, faceEmbedding (Float[])` | `faceEmbedding` 128-dim usato per il matching. `region` = Nord/Centro/Sud (pronuncia). |
| **USP** | `label (unique), description, clients (M-N)` | Catalogo USP. Collegate ai clienti per filtrare video suggeriti. |
| **Client** | `name, referente, indirizzo, raggioKm, budgetGiornaliero, latitude, longitude, metaAdAccountId, metaAdAccountName, geoZoneId, usps (M-N)` | Geolocalizzato (geocoding automatico da indirizzo). `raggioKm` default 30. |
| **MetaCampaignLink** | `fbCampaignId (unique), fbCampaignName, clientId, videoId (opt), principalFbAdId (opt), status` | Decisione utente per campagna FB: `pending` → `linked` o `ignored`. |
| **MetaAdLink** | `fbAdId (unique), fbAdName, fbAdsetId, fbCampaignId, clientId` | Tracking ads visti, per aggregare KPI per video via campagna. |
| **GeoZone** | `label (unique), latitude, longitude, radiusKm` | Aree geo per targeting. |
| **KPI** | `videoId, clientId, actorId, uspId, impressions, clicks, ctr, spend, dateRange` | Tabella metriche (non usata per ora — i KPI Meta sono calcolati in real-time dall'API). |
| **AppSetting** | `key (PK), value` | Config app key/value. Usato per `META_ACCESS_TOKEN`. |
| **VideoActor** | `videoId+actorId (PK), confidence` | Pivot M-N. |
| **VideoClient** | `videoId+clientId (PK)` | Pivot M-N. |

**Convenzione `undefined` vs `null` in Prisma**: per resettare un campo JSON usiamo `Prisma.DbNull`, mai `undefined` (che Prisma ignora). Esempio in `routes/videos.ts` su retry-analysis.

**PrismaClient singleton**: `backend/src/prisma.ts` esporta un'unica istanza. Mai `new PrismaClient()` sparso nei file.

### Migrations

| Migration | Cosa fa |
|---|---|
| `0001_baseline` | Baseline iniziale, ricreato dal `db pull` per riallineare allo schema effettivo |
| `0002_client_fields` | Aggiunge `referente`, `indirizzo` a `Client`. Rende opzionali `metaAdAccountId` e `geoZoneId` (pronti per FB) |

---

## 6. API endpoints

Tutte sotto `http://localhost:3001/api`. Le route file: `routes/videos.ts`, `routes/actors.ts`, `routes/usp.ts`, `routes/clienti.ts`.

### Videos
| Metodo | Endpoint | Cosa fa |
|---|---|---|
| POST | `/videos/upload` | Multipart: `video` (file) + `name` + `uspLabel?` + `actorIds?`. Calcola fingerprint, salva su MinIO, lancia analisi in background. Risponde `{status:"analyzing"}`. 409 se duplicato. |
| GET | `/videos` | Lista video (libreria), include presigned URL thumbnail, attori, USP. |
| GET | `/videos/:id` | Dettaglio singolo video con analisi e candidati attori. |
| GET | `/videos/:id/url` | Presigned URL temporaneo (1h) per playback. |
| GET | `/videos/analysis-status/:id` | Polling: ritorna `{status, analysis?}`. Usato dal widget upload. |
| POST | `/videos/:id/confirm` | Body validato con `VideoConfirmSchema` (Zod). Promuove draft photos, salva attori M-N, set `status="completed"`. |
| POST | `/videos/:id/cancel-analysis` | Imposta status special "analyzing-canceled" così l'updateMany non finalizza. |
| POST | `/videos/:id/retry-analysis` | Rilancia il flusso AI da capo, resetta `analysisData` a `Prisma.DbNull`. |
| DELETE | `/videos/:id` | Cancella record DB + file MinIO + draft photos orfane. |

### Actors
| Metodo | Endpoint | Cosa fa |
|---|---|---|
| GET | `/actors` | Lista attori con `videoCount` aggregato + presigned URL foto. |
| POST | `/actors` | Multipart: `name` + `gender?` + `region?` + `photo?`. Calcola `faceEmbedding` se foto presente. |
| PUT | `/actors/:id` | Update + ricalcola embedding se nuova foto + elimina vecchia foto da MinIO. |
| DELETE | `/actors/:id` | Cancella record + foto MinIO. |

### USP
| Metodo | Endpoint | Cosa fa |
|---|---|---|
| GET | `/usp` | Lista USP con `videoCount`. |
| POST | `/usp` | Crea `{label, description}` (label unique). |
| PUT | `/usp/:id` | Update label/description. |
| DELETE | `/usp/:id` | Elimina USP (i video associati restano con `uspId=null`). |

### Clienti
| Metodo | Endpoint | Cosa fa |
|---|---|---|
| GET | `/clienti` | Lista clienti `{id, nome, referente, indirizzo}`. |
| POST | `/clienti` | Crea `{nome, referente?, indirizzo?}` (nome obbligatorio). |
| PUT | `/clienti/:id` | Update con preservazione dei campi non passati. |
| DELETE | `/clienti/:id` | Elimina record. |

### Health
- `GET /health` → `{status: "ok"}`

---

## 7. Servizi backend

### `services/VideoService.ts`
Gestisce **MinIO** + helper Prisma per i video.
- `uploadToMinio`, `uploadActorPhoto`, `uploadActorPhotoDraft` → upload con chiavi convenzionali
- `promoteDraftToActorPhoto` → copia draft → actors + delete draft
- `deleteFile` → silent delete (ignora errori 404)
- `getPresignedUrl` → URL temporaneo 1h
- `getFileAsBase64` → per passaggio a Gemini
- `createFingerprint` (SHA-256), `checkDuplicate`, `createVideo`, `getVideoById`

### `services/GeminiService.ts`
Wrapper su Gemini File API.
- **Coda interna** (`runOnGeminiQueue`) per evitare rate-limit
- **Retry esponenziale** (`callWithRetry`) su errori transitori
- `analyzeVideo()` → upload File API + prompt strutturato → JSON parsato
- `updateVideoWithAnalysis()` → applica il risultato sul record DB

Il prompt chiede: descrizione, hook, body, CTA, trascrizione audio (`spokenCopy`), USP suggerito, stagionalità, candidati attori (con descrizione fisica e timestamp).

### `services/FaceRecognitionService.ts`
- `ensureModelsLoaded()` → carica i 3 modelli (`face-models/`) al primo uso
- `detectActorCandidates(videoBuffer)` → pipeline completa frame → cluster → match → draft photos
- `computeEmbeddingFromBuffer(photoBuffer)` → embedding singola foto (usato da `POST /actors`)
- `cropFaceFromFrame()` → ritaglio 1.5× la bbox del volto come thumbnail draft

I 3 modelli sono in `backend/face-models/` (12 MB totali) e sono escluse dal git via `.gitignore`.

---

## 8. Frontend e **coerenza grafica**

> **Questa sezione è normativa, non descrittiva.** Qualunque nuova sezione/feature DEVE rispettare questi pattern. Lo sviluppatore che aggiunge qualcosa in violazione di queste regole sta peggiorando l'app, non migliorandola.

File: `frontend/index.html` (SPA single-file).

### 8.1 Layout di una pagina

Ogni "tab" del nav (Libreria, Attori, USP, Clienti) DEVE avere la stessa struttura:

```html
<div id="page-XXX" class="page">
  <main class="max-w-6xl mx-auto px-6 py-10">
    <div class="flex items-center justify-between mb-8">
      <h2 class="text-xl font-semibold text-gray-900">[Titolo]</h2>
      <div class="flex items-center gap-3">
        <div class="view-toggle" id="view-toggle-XXX">
          <button data-mode="grid" ...>icona griglia</button>
          <button data-mode="list" ...>icona elenco</button>
        </div>
        <button onclick="..." class="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition">
          + Nuovo [entità]
        </button>
      </div>
    </div>
    <div id="XXX-container">…</div>
    <p id="XXX-count" class="text-sm text-gray-400 mt-6 text-center"></p>
  </main>
</div>
```

Elementi obbligatori:
- **Titolo** a sinistra, `text-xl font-semibold text-gray-900`.
- **Toggle grid/list** a destra accanto al pulsante azione (eccetto Libreria che usa grid sempre).
- **Pulsante azione primario**: blu (`bg-blue-600`), label `+ Nuovo X`.
- **Contatore in fondo**, centrato, `text-gray-400`.

### 8.2 View grid

Card 3 colonne identica per Attori/USP/Clienti:

```html
<div class="grid grid-cols-3 gap-6">
  <div class="bg-white rounded-lg border border-gray-200 p-5 hover:shadow-md transition cursor-pointer relative group" onclick="openEdit...">
    <button class="absolute top-2 right-2 ... opacity-0 group-hover:opacity-100 ...">🗑</button>
    <p class="font-semibold text-gray-900 text-sm truncate mb-2 pr-8">Titolo</p>
    <p class="text-xs text-gray-500">Meta info</p>
  </div>
</div>
```

Per le card con foto (Attori, Video) si aggiunge un `video-card-thumb` in alto. Il bottone elimina è **sempre tondo, bianco con bordo, hover rosso, visibile solo on group-hover**.

### 8.3 View list

Riga con classe `video-list-row` (definita in CSS):

```html
<div class="video-list-row" onclick="openEdit...">
  <div class="video-list-thumb">…</div>   <!-- opzionale, solo se ha thumb -->
  <div class="flex-1 min-w-0">
    <p class="font-semibold text-gray-900 text-sm truncate mb-1">Titolo</p>
    <p class="text-xs text-gray-500 truncate">Meta info</p>
  </div>
  <button class="ml-2 text-gray-400 hover:text-red-600 p-2 flex-shrink-0">🗑</button>
</div>
```

### 8.4 Modal

Tutti i modal usano la stessa struttura a 3 zone (header / body / footer con bordi):

```html
<div id="modal-XXX-overlay" class="modal-overlay">
  <div class="modal-box w-full max-w-md mx-4">
    <div class="p-6 border-b border-gray-200">
      <h2 class="text-lg font-semibold text-gray-900">Titolo modal</h2>
    </div>
    <div class="p-6 space-y-4">
      <!-- campi form -->
      <div id="error-XXX" class="error-banner"></div>
    </div>
    <div class="px-6 py-4 border-t border-gray-200 flex gap-3 justify-end">
      <button class="px-4 py-2 text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 text-sm font-medium">Annulla</button>
      <button class="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-medium">Salva [entità]</button>
    </div>
  </div>
</div>
```

Regole non negoziabili:
- **Niente asterischi rossi accanto ai label obbligatori.** L'asterisco normale `*` accanto al nome del campo è sufficiente (es. "Nome cliente *").
- **Pulsante "Annulla"** sempre a sinistra, bordo grigio, testo grigio.
- **Pulsante primario** sempre a destra, blu, label specifica ("Salva attore", "Salva USP", "Salva cliente", non solo "Salva").
- **Errori** dentro `<div class="error-banner">` (componente esistente).

### 8.5 Palette

| Uso | Colore | Tailwind |
|---|---|---|
| Azione primaria | Blu | `bg-blue-600 hover:bg-blue-700` |
| Testo principale | Grigio scuro | `text-gray-900` |
| Testo secondario | Grigio medio | `text-gray-500` / `text-gray-600` |
| Testo terziario / counter | Grigio chiaro | `text-gray-400` |
| Bordi | Grigio leggero | `border-gray-200` / `border-gray-300` |
| Hover row/card | `hover:bg-gray-50` o `hover:shadow-md` |
| Errore | Rosso | `text-red-600`, `bg-red-50` per banner |
| Successo | Verde | `text-green-600` |
| Stato "analyzing" | Giallo/ambra | `bg-yellow-100 text-yellow-800` |
| Stato "pending review" | Blu chiaro | `bg-blue-100 text-blue-800` |
| Stato "failed" | Rosso chiaro | `bg-red-100 text-red-800` |

### 8.6 View mode persistente

Ogni pagina con toggle grid/list ricorda l'ultima scelta in `localStorage` con chiave `vm-{page}`. Default sensato per ogni pagina:
- Libreria → `grid`
- Attori → `list`
- USP → `grid`
- Clienti → `grid`

### 8.7 Widget upload galleggiante

In basso a destra, sempre presente quando ci sono upload/analisi attivi. Mostra:
- Per ogni file: barra di progresso reale (durante upload) o fake-asintotica (durante analisi, ~165s al 95%)
- Conta upload attivi nel header
- Auto-collapse quando finiscono tutti

### 8.8 Naming

L'app si chiama **EdilFlow**. Non "EdilFlow Creative", non "edilflow-creative" (è solo il nome della cartella git). Nel `<title>` e nell'header sempre solo "EdilFlow".

---

## 9. Storage MinIO

Bucket: `edilflow-videos`. Layout convenzionale:

```
videos/{timestamp}-{filename}      → video originali caricati
actors/{timestamp}-{name}.{ext}    → foto attori confermati
drafts/{timestamp}-{hex}.{ext}     → foto candidate (temporanee)
```

Le **draft photos** sono temporanee per definizione. Vengono promosse a `actors/` alla conferma utente, oppure eliminate al `confirm` (se l'utente scarta l'attore) o al `delete video`.

Tutte le URL servite al frontend sono **presigned** (scadenza 1h). Mai esposti i metodi diretti S3 al browser.

---

## 10. Variabili ambiente

Vedi `backend/.env.example`.

| Var | Default | Note |
|---|---|---|
| `DATABASE_URL` | `postgresql://user:password@localhost:5432/edilflow_dev` | Connessione Prisma |
| `MINIO_ENDPOINT` | `http://localhost:9000` | API MinIO |
| `MINIO_ACCESS_KEY` | `minioadmin` | |
| `MINIO_SECRET_KEY` | `minioadmin` | |
| `MINIO_BUCKET` | `edilflow-videos` | |
| `GEMINI_API_KEY` | (richiesta) | Google AI Studio |
| `PORT` | `3001` | Backend |
| `NODE_ENV` | `development` | In dev il CORS è aperto, in prod restringe |
| `CORS_ORIGIN` | `http://localhost:3000` | Solo in produzione |

---

## 11. Setup, build, deploy

### Sviluppo locale

```bash
cd backend
npm install
npx prisma migrate deploy
npx prisma generate
npm run dev      # tsx watch su src/app.ts
```

Frontend: aprire `frontend/index.html` direttamente nel browser (in dev il CORS è permissivo) oppure servirlo con `npx serve frontend` su porta 3000.

### Test face recognition

In `backend/scripts/`:
- `face-test-2photos.ts` → confronta embedding tra 2 foto
- `face-test-video.ts` → cluster attori in un video
- `face-test-match.ts` → match cluster contro DB attori

Si lanciano con `npx tsx scripts/face-test-XXX.ts`.

### Produzione

Non ancora deployato. Quando si farà:
- `npm run build` → emette `dist/`
- `node dist/index.js`
- `NODE_ENV=production` + `CORS_ORIGIN` esplicito
- MinIO dietro reverse proxy con HTTPS
- Postgres managed (RDS / Supabase / similar)

---

## 12. Sicurezza (cosa è già protetto)

- **CORS**: aperto in dev, restritto in prod a `CORS_ORIGIN`
- **Body JSON**: max 2 MB
- **Upload video**: max 500 MB (multer)
- **Upload foto attore**: max 10 MB
- **JSON.parse `actorIds`**: parsato in try/catch + type check su array di stringhe
- **Schema Zod**: `VideoUploadSchema` e `VideoConfirmSchema` validano i body
- **Prisma**: protegge da SQL injection by default
- **No credenziali nel frontend**: ogni accesso file passa da presigned URL backend

Cosa NON è ancora protetto:
- **Autenticazione utente** (l'app è interna, accesso via VPN aziendale)
- **Rate limiting** (non necessario per uso interno)

---

## 13. Integrazione Meta / Facebook Ads (implementata)

L'integrazione Meta Ads è attiva. Ecco come funziona:

### 13.1 Token e configurazione
- Il token Meta viene salvato dal frontend tramite `PUT /api/settings/META_ACCESS_TOKEN` (modello `AppSetting`).
- Il backend lo legge dal DB a ogni richiesta, non serve riavviare.

### 13.2 Collegamento cliente ↔ ad account
- Ogni `Client` ha un campo opzionale `metaAdAccountId` (es. `act_123456`).
- La UI mostra gli ad account FB disponibili e permette di associarli al cliente.

### 13.3 Flusso campagne
1. **Sync campagne** — `GET /api/meta/clienti/:id/campaigns` interroga l'API Meta e scopre campagne/adset/ads attive. Le campagne vengono tracciate in `MetaCampaignLink` (stato `pending`). Gli ads singoli in `MetaAdLink`.
2. **Decisione utente** — Per ogni campagna nuova, l'utente può:
   - **Analizza e importa** (`link-by-fb-video`) — scarica l'MP4 da FB, fa deduplicazione 3-layer, se nuovo importa e lancia Gemini
   - **Associa a video esistente** (`link-with-video`) — linka manualmente a un video già in libreria
   - **Ignora** — cambia stato a `ignored`
   - **Scollega** — riporta una campagna linkata a `pending`
3. **Deduplicazione 3-layer** — Quando un video viene scaricato da FB:
   - Layer 1: `metaFbVideoId` (match esatto, istantaneo)
   - Layer 2: `fingerprint` SHA-256 del file / `audioFingerprint` audio dal sec 10 / `audioFingerprintTail` ultimi 10 sec
   - Layer 3: `faceSignature` — confronto embedding facciali (cosine similarity)
   - Se match con confidence media → `409` al frontend → modal confronto video side-by-side → utente decide
4. **Ad principale** — Una campagna DCT ha 3 ads gemelli. L'utente sceglie quale è il "principale" (`principalFbAdId`), che diventa il video di riferimento. I 3 ads condividono la stessa decisione.

### 13.4 KPI
- `GET /api/meta/video-kpis?since&until` — KPI aggregate per video (spend, clicks, impressions, leads, CTR, CPL)
- `GET /api/meta/clienti-kpis?since&until` — KPI aggregate per cliente, con breakdown per video
- `GET /api/meta/clienti/:id/kpis-timeseries?since&until` — Serie giornaliera lead/CPL per grafico andamento
- I KPI vengono interrogati in tempo reale dall'API Meta (no caching/cronjob) con i date range configurati dall'utente.

### 13.5 Video suggeriti
- `GET /api/clienti/:id/video-suggestions?limit=5` — Algoritmo di ranking che:
  - Filtra video con USP compatibili al cliente
  - Esclude video già usati dallo stesso cliente
  - Penalizza video usati in zone geografiche sovrapposte
  - Ordina per CPL storico (migliori in cima), poi "mai usato" come bonus
  - Mostra preview video al hover con autoplay

### 13.6 Mappa clienti
- Nella pagina Clienti c'è una mappa Leaflet/OpenStreetMap con tutti i clienti geolocalizzati.
- Ogni marker mostra un cerchio con il raggio d'azione del cliente.
- Tooltip all'hover: nome, raggio, video attivi collegati.
- Click sul marker → apre il dettaglio cliente.

---

## 14. Struttura cartelle

```
edilflow-creative/
├── README.md                       Setup e quickstart
├── ARCHITETTURA.md                 Questo documento
├── EdilFlow_Creative_Brief.md      Brief originario
├── IMPLEMENTATION_SPEC.md          Spec implementativa iniziale
├── .gitignore
├── backend/
│   ├── .env / .env.example
│   ├── package.json
│   ├── tsconfig.json
│   ├── prisma/
│   │   ├── schema.prisma           ← fonte di verità del DB
│   │   ├── seed.ts
│   │   └── migrations/
│   │       ├── 0001_baseline/
│   │       └── 0002_client_fields/
│   ├── face-models/                ← modelli ML (no git)
│   ├── scripts/                    ← test script face recognition
│   └── src/
│       ├── index.ts                ← entry point (bootstrap server)
│       ├── app.ts                  ← Express app + middleware + routes mount
│       ├── prisma.ts               ← PrismaClient singleton
│       ├── routes/
│       │   ├── videos.ts
│       │   ├── actors.ts
│       │   ├── usp.ts
│       │   ├── clienti.ts
│       │   ├── meta.ts          ← integrazione Meta Ads (campagne, KPI, dedup)
│       │   └── settings.ts     ← AppSetting key/value (token Meta, ecc.)
│       └── services/
│           ├── VideoService.ts     ← MinIO + helper Prisma video
│           ├── GeminiService.ts    ← analisi video
│           └── FaceRecognitionService.ts
└── frontend/
    └── index.html                  ← intera SPA
```

---

## 15. Convenzioni di lavoro

Per lo sviluppatore che subentra:

1. **Mai `new PrismaClient()`**: usa il singleton da `src/prisma.ts`.
2. **Mai `analysisData: undefined`** per resettare un JSON: usa `Prisma.DbNull`.
3. **Mai import dinamici** se non strettamente necessario (eccezione documentata: `node-fetch` in GeminiService per compatibilità ESM).
4. **Mai introdurre framework frontend** senza una discussione preliminare. La SPA single-file è una scelta consapevole.
5. **Mai rompere la coerenza grafica** (sezione 8). Se serve una variante, prima discuterla.
6. **Commit message in italiano** (convenzione di questo progetto).
7. **Validazione body**: usa Zod, non `req.body.x` diretto, per qualunque nuovo endpoint che riceve dati.
8. **File MinIO orfani**: ogni `DELETE` di un record che ha un riferimento storage deve fare `deleteFile()` dopo.

---

_Ultimo aggiornamento: questo documento riflette lo stato del repo al commit corrente. Aggiornare ad ogni cambiamento architetturale rilevante._
