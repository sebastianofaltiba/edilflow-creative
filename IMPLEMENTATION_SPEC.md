# EdilFlow Creative — Specification di Implementazione

> **Documento vivo.** Aggiornato dopo ogni feature. Rivisto per pulizia architetturale.
> Ultima revisione: 18 maggio 2026

---

## 1. Architettura di sistema

```
┌─────────────────────────────────────────────────────────────┐
│                        FRONTEND (Next.js + shadcn/ui)        │
│  - Upload page                                               │
│  - Video library                                             │
│  - Actor management                                          │
│  - Client management                                         │
│  - UISP taxonomy manager                                     │
└────────────────────────┬────────────────────────────────────┘
                         │ API REST
┌────────────────────────▼────────────────────────────────────┐
│                   BACKEND (Node.js + Express)               │
│  - Video service (upload, analysis, deduplication)          │
│  - Actor service (matching, CRUD)                           │
│  - UISP service                                             │
│  - Client service                                           │
│  - Gemini integration (video analysis)                       │
│  - Meta API integration (Phase 2)                            │
└────────────────────────┬────────────────────────────────────┘
                         │ Prisma ORM
┌────────────────────────▼────────────────────────────────────┐
│                   DATABASE (PostgreSQL)                      │
│  - videos                                                    │
│  - actors                                                    │
│  - uisps                                                     │
│  - clients                                                   │
│  - video_actors (many-to-many)                              │
│  - video_clients (many-to-many)                             │
│  - kpis (Phase 2)                                           │
└─────────────────────────────────────────────────────────────┘
                         │
┌────────────────────────▼────────────────────────────────────┐
│              OBJECT STORAGE (Minio / S3-compatible)         │
│  - Video files (.mp4)                                        │
│  - Thumbnails (optional, Phase 2)                           │
└─────────────────────────────────────────────────────────────┘
                         │
┌────────────────────────▼────────────────────────────────────┐
│                    EXTERNAL APIs                            │
│  - Gemini 3.1 Pro (video analysis)                          │
│  - Meta Marketing API (Phase 2+)                            │
└─────────────────────────────────────────────────────────────┘
```

---

## 2. Modelli dati (Prisma schema)

### Video
```prisma
model Video {
  id              String   @id @default(uuid())
  name            String   // nome file originale
  description     String?  // descrizione narrativa (da Gemini)
  fingerprint     String   @unique // hash per deduplicazione
  duration        Int      // secondi
  storageUrl      String   // percorso in Minio
  uisp            UISP     @relation(fields: [uispId], references: [id])
  uispId          String
  seasonality     String[] // ["winter", "spring", "summer", "fall"]
  actors          VideoActor[]
  clients         VideoClient[]
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
}

model Actor {
  id              String   @id @default(uuid())
  name            String
  gender          String?  // "M" | "F" | null
  region          String?  // regione di provenienza
  videos          VideoActor[]
  createdAt       DateTime @default(now())
}

model VideoActor {
  video           Video    @relation(fields: [videoId], references: [id], onDelete: Cascade)
  videoId         String
  actor           Actor    @relation(fields: [actorId], references: [id], onDelete: Cascade)
  actorId         String
  confidence      Float?   // 0-1: quanto Gemini è sicuro
  @@id([videoId, actorId])
}

model UISP {
  id              String   @id @default(uuid())
  label           String   @unique // "Risparmio economico", "Urgenza", etc.
  description     String   // aiuta Gemini a riconoscerla
  videos          Video[]
  createdAt       DateTime @default(now())
}

model Client {
  id              String   @id @default(uuid())
  name            String
  metaAdAccountId String   @unique // es: "act_949988901011454"
  geoZone         GeoZone  @relation(fields: [geoZoneId], references: [id])
  geoZoneId       String
  videos          VideoClient[]
  createdAt       DateTime @default(now())
}

model GeoZone {
  id              String   @id @default(uuid())
  label           String   @unique // es: "Milano (raggio 50km)"
  latitude        Float
  longitude       Float
  radiusKm        Float
  clients         Client[]
}

model VideoClient {
  video           Video    @relation(fields: [videoId], references: [id], onDelete: Cascade)
  videoId         String
  client          Client   @relation(fields: [clientId], references: [id], onDelete: Cascade)
  clientId        String
  @@id([videoId, clientId])
}

// Phase 2:
model KPI {
  id              String   @id @default(uuid())
  video           Video?   @relation(fields: [videoId], references: [id])
  videoId         String?
  client          Client?  @relation(fields: [clientId], references: [id])
  clientId        String?
  actor           Actor?   @relation(fields: [actorId], references: [id])
  actorId         String?
  uisp            UISP?    @relation(fields: [uispId], references: [id])
  uispId          String?
  impressions     Int
  clicks          Int
  ctr             Float
  spend           Float
  dateRange       String   // "2026-05-01/2026-05-31"
  createdAt       DateTime @default(now())
}
```

---

## 3. Contratti API (Backend)

### Upload Video
```
POST /api/videos/upload
Content-Type: multipart/form-data

Body:
  - file: File (.mp4)

Response 200:
{
  "id": "uuid",
  "name": "filename.mp4",
  "status": "analyzing",
  "duplicateDetected": false,
  "analysisProgress": 0
}

Response 409 (duplicato rilevato):
{
  "id": "uuid",
  "status": "duplicate_detected",
  "existingVideo": { id, name, description, ... },
  "action_required": true
}
```

### Analisi Gemini (asincrona)
```
GET /api/videos/{id}/analysis-status

Response:
{
  "status": "analyzing" | "complete" | "failed",
  "progress": 0-100,
  "result": {
    "description": "...",
    "actors": [{ id, name, confidence, isNew }],
    "uisp": { id, label },
    "seasonality": ["winter", "summer"],
    "duration": 45
  }
}
```

### Associa Video a Cliente
```
POST /api/videos/{videoId}/assign-client

Body:
{
  "clientId": "uuid"
}

Response 200:
{ "videoClientId": "..." }

Response 409 (conflitto geografico):
{
  "conflict": true,
  "reason": "geographical_overlap",
  "overlappingClients": [ ... ],
  "canOverride": true
}
```

---

## 4. Componenti UI (Frontend)

### Page: `/upload`
- Sezione drag-drop per file locale
- Input per URL Meta (nascosto, per Phase 2)
- Progress bar: upload → analisi Gemini
- Toast per duplicati rilevati
- Link a video library

### Modal: Duplicate Detection
- Mostra video attuale vs. video esistente (side-by-side)
- Video player inline
- Pulsanti: "Salva comunque" | "Revisione manuale" | "Annulla"

### Modal: Actor Selection
- Tabella attori che potrebbero corrispondere
- Checkbox per selezionarli
- Button "Aggiungi nuovo attore"
- Form per compilare nome, genere, regione

### Page: `/library`
- Tabella video con colonne: nome, UISP, attori, clienti, data
- Filtri: UISP, stagionalità, attori
- Edit inline per descrizione
- Pulsante "Associa cliente"

---

## 5. Flusso upload video (Fase 1)

**Step 1:** Utente carica file .mp4 (drag-drop)

**Step 2:** Backend riceve file → calcola fingerprint → verifica duplicati
- Se no duplicato → Step 3
- Se duplicato → mostra Modal Duplicate Detection

**Step 3:** Backend carica file in Minio, invia a Gemini per analisi

**Step 4:** Frontend long-poll su `/api/videos/{id}/analysis-status`
- Mostra progress bar

**Step 5:** Gemini torna analisi (descrizione, attori, UISP, stagionalità)

**Step 6:** Frontend mostra form di review:
- Descrizione (editabile)
- UISP scelto (dropdown, preselezionato)
- Attori riconosciuti (con confidence %)
- Per ogni attore: "Match con DB" oppure "Nuovo attore"
- Stagionalità (checkboxes)

**Step 7:** Utente approva/modifica, salva

**Step 8:** Video salvato in DB, visibile in `/library`

---

## 6. Rilevamento duplicati

**Meccanismo:** Video fingerprinting usando `perceptual hashing` (libreria: `pHash` o `phash-python-binding`)

- Calcolato al primo upload
- Memorizzato in DB
- Confronto al caricamento nuovo: se similarity > 95% → duplicato
- UX: mostra entrambi i video side-by-side perché utente decida

**Nota:** Non è fingerprinting crittografico. Due versioni dello stesso video (crop diversi, watermark aggiunto) risulteranno un duplicato. Utente sceglie.

---

## 7. Integrazione Gemini (Fase 1)

**Servizio:** `GeminiAnalysisService`

Input:
- URL video in Minio (temporaneo, via presigned URL)

Output:
- `description` (string, narrativa)
- `actors` (array: name, inferred gender, region if visible)
- `uisp` (singolo, scelto dalla lista predefinita)
- `seasonality` (array: "winter", "spring", "summer", "fall")

**Prompt structure:**
```
Analizza questo video pubblicitario e rispondi in JSON:
{
  "description": "...",
  "actors": [{ "name": "...", "gender": "M|F|?", "region": "..." }],
  "uisp": "label_from_[Risparmio, Urgenza, Qualità, ...]",
  "seasonality": ["winter", ...]
}

UISP disponibili:
- Risparmio economico
- Urgenza/Scadenza
- Qualità/Durabilità
- Sostenibilità
- Innovazione
...
```

---

## 8. Gestione conflitti geografici

**Servizio:** `GeographicConflictService`

Quando utente associa video a un cliente:
1. Recupera `geoZone` del cliente
2. Cerca altri clienti con `geoZone.radiusKm` sovrapposti
3. Se sovrapposti e il video è già associato → conflict
4. Torna errore 409 con lista clienti in conflitto
5. Frontend chiede: "Rimuovere il video da clienti sovrapposti?" oppure "Annulla"

**Non è gestito da Gemini.** È logica pura del backend.

---

## 9. Stack tecnico

### Backend
- **Runtime:** Node.js 22 (LTS)
- **Framework:** Express.js
- **ORM:** Prisma
- **Validation:** Zod
- **File upload:** multer
- **Object storage:** aws-sdk-js (per Minio S3-compatible)
- **Gemini integration:** @google/generative-ai SDK
- **Fingerprinting:** pHash (via binding Node.js)

### Frontend
- **Framework:** Next.js 15 (App Router)
- **UI library:** shadcn/ui
- **Styling:** Tailwind CSS
- **HTTP client:** axios
- **State:** React Context (App Router, no Redux needed)
- **Video player:** react-player

### Database
- **Postgres:** lokale per dev, VPS per prod
- **Prisma Studio:** per debugging schema

### Object Storage
- **Dev:** Minio in Docker
- **Prod:** Minio su Hostinger KVM

---

## 10. Implementazione decisioni

### Perché Node.js + Express?
- Piattaforma unificata (JS/TS ovunque)
- Ecosystem maturo per file upload + streaming
- Semplice da deployare su Hostinger

### Perché PostgreSQL?
- Relazionale: molti-a-molti (video-attori, video-clienti)
- ACID per integrità dati
- Portabile locale → VPS senza problemi
- Prisma rende migrations semplici

### Perché Gemini 3.1 Pro?
- Video nativo (non text-based)
- Costo metà di GPT-4V
- Temporal reasoning per scena sequenziale

### Perché pHash per duplicati?
- Percettivo: cattura similarità visiva
- Non richiede modelli pesanti
- Veloce: O(1) lookup su database

---

## 11. Vincoli noti

- **URL Meta expires:** i link `source` da Meta API scadono. Non salvare URL diretti in DB; salvare come "da richiedere a Meta" (Phase 2)
- **Gemini quota:** video analysis richiede quota. Budget: ?
- **Minio storage:** assumendo 100 video × 50MB medio = 5GB. OK per Hostinger KVM 4.

---

## 12. Roadmap (fasi)

### Fase 1 (ADESSO)
- ✅ Database schema
- ✅ Backend API (upload, analysis, duplicate detection)
- ✅ Frontend (upload page, library, actor selection)
- ✅ Integrazione Gemini

### Fase 2 (Dopo)
- Meta Ads Insights API (fetch video metriche)
- KPI calculation e aggregazione
- Dashboard performance

### Fase 3 (Dopo)
- AI suggerimenti (Gemini + ML su KPI)
- Recommendation engine

---

## 13. File structure

```
edilflow-creative/
├── backend/
│   ├── src/
│   │   ├── services/
│   │   │   ├── VideoService.ts
│   │   │   ├── ActorService.ts
│   │   │   ├── GeminiService.ts
│   │   │   ├── GeographicConflictService.ts
│   │   │   └── ...
│   │   ├── routes/
│   │   │   ├── videos.ts
│   │   │   ├── actors.ts
│   │   │   └── ...
│   │   ├── middleware/
│   │   ├── utils/
│   │   └── app.ts
│   ├── prisma/
│   │   └── schema.prisma
│   ├── .env
│   └── package.json
├── frontend/
│   ├── app/
│   │   ├── upload/
│   │   │   └── page.tsx
│   │   ├── library/
│   │   │   └── page.tsx
│   │   ├── components/
│   │   │   ├── UploadZone.tsx
│   │   │   ├── DuplicateModal.tsx
│   │   │   ├── ActorSelection.tsx
│   │   │   └── ...
│   │   └── layout.tsx
│   ├── .env.local
│   └── package.json
├── IMPLEMENTATION_SPEC.md (questo file)
└── EdilFlow_Creative_Brief.md
```

---

**Fine dello spec iniziale. Approvazione necessaria prima di procedere.**
