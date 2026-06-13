# EdilFlow

Piattaforma interna per la gestione della libreria video creativi nel settore edile, con analisi AI automatica e tracking KPI da Facebook Ads.

## Cosa fa

- **Libreria video** — Carica video pubblicitari, li analizza automaticamente con Gemini AI (descrizione, hook, body, CTA, trascrizione audio) e li cataloga per USP, stagionalità e attori
- **Riconoscimento attori** — Identifica automaticamente i volti nei video tramite face recognition (SSD MobileNet + face-api) e li associa agli attori già presenti nel database
- **Gestione USP** — Catalogo centralizzato delle Unique Selling Propositions. Gemini suggerisce automaticamente le USP più adatte durante l'analisi
- **Gestione clienti** — Anagrafica clienti con geolocalizzazione, mappa interattiva e raggio d'azione
- **Integrazione Meta Ads** — Collegamento ad account Facebook, sync campagne, import video da FB con deduplicazione 3-layer, KPI in tempo reale (spend, click, CTR, lead, CPL)
- **Video suggeriti** — Per ogni cliente, ranking automatico dei video migliori basato su CPL storico, USP compatibili e sovrapposizione geografica

## Architettura

```
Browser ──► Nginx (:80) ──┬──► Frontend (index.html statico)
                          ├──► Backend Express (:3001) ──┬──► PostgreSQL
                          │                              └──► MinIO (storage video/foto)
                          └──► MinIO proxy (/storage/)

Backend (async, in background):
  ├── Gemini File API → analisi video (descrizione, USP, stagionalità)
  ├── face-api + ffmpeg → riconoscimento attori
  └── Meta Graph API → campagne, KPI
```

Tutto gira in **Docker Compose** su una VPS. Il frontend è una SPA single-file (`frontend/index.html`) in vanilla JS + Tailwind — nessun framework, nessun build step.

## Stack

| Layer | Tecnologia |
|---|---|
| Backend | Node.js 20 + Express + TypeScript (ESM) |
| Database | PostgreSQL 15 |
| ORM | Prisma |
| Storage | MinIO (S3-compatibile) |
| AI video | Google Gemini Flash |
| Face recognition | @vladmandic/face-api + tfjs-node + ffmpeg |
| Frontend | HTML + Tailwind CSS + Vanilla JS |
| Reverse proxy | Nginx |
| Orchestrazione | Docker Compose |

## Struttura progetto

```
edilflow-creative/
├── docker-compose.yml          # Orchestrazione servizi
├── .env                        # Variabili d'ambiente (NON nel repo)
├── .env.example                # Template variabili
├── nginx/
│   └── nginx.conf              # Reverse proxy config
├── frontend/
│   └── index.html              # SPA completa (libreria, attori, USP, clienti, Meta)
├── backend/
│   ├── Dockerfile
│   ├── package.json
│   ├── tsconfig.json
│   ├── prisma/
│   │   ├── schema.prisma       # Schema DB (fonte di verità)
│   │   ├── seed.ts             # Dati di esempio
│   │   └── migrations/         # Migrazioni versionate
│   ├── face-models/            # Modelli ML per face recognition (~12MB)
│   ├── scripts/                # Script diagnostici (face recognition test)
│   └── src/
│       ├── index.ts            # Entry point
│       ├── app.ts              # Express app + middleware + route mount
│       ├── prisma.ts           # PrismaClient singleton
│       ├── routes/
│       │   ├── videos.ts       # CRUD video + upload + analisi + review
│       │   ├── actors.ts       # CRUD attori (con face embedding)
│       │   ├── usp.ts          # CRUD USP
│       │   ├── clienti.ts      # CRUD clienti + geo + video suggeriti
│       │   ├── meta.ts         # Integrazione Meta Ads (campagne, KPI, dedup)
│       │   └── settings.ts     # Config app (token Meta)
│       └── services/
│           ├── VideoService.ts            # MinIO storage
│           ├── GeminiService.ts           # Analisi video con Gemini
│           ├── FaceRecognitionService.ts  # Face detection + clustering + matching
│           ├── VideoDeduplicationService.ts # Dedup 3-layer
│           └── SettingsService.ts         # Lettura/scrittura AppSetting
└── scripts/
    └── backup-postgres.sh      # Backup automatico DB
```

---

## Deploy su VPS

### Prerequisiti

- VPS con Ubuntu e Docker installato
- Accesso SSH (`ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud`)
- Chiave API Google Gemini ([Google AI Studio](https://aistudio.google.com/))
- Token Meta System User (per integrazione Facebook Ads)

### Primo deploy

```bash
# 1. Clona il repo sulla VPS
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud
git clone <repo-url> /root/edilflow-creative
cd /root/edilflow-creative

# 2. Configura le variabili d'ambiente
cp .env.example .env
nano .env   # inserisci GEMINI_API_KEY, password sicure, ecc.

# 3. Avvia tutti i servizi
docker compose up -d --build

# 4. Verifica
curl http://localhost/health   # → {"status":"ok"}
```

L'app sarà disponibile su `http://<IP-VPS>`.

### Aggiornamento (dopo un push su GitHub)

```bash
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  'cd /root/edilflow-creative && git pull && docker compose build backend && docker compose up -d'
```

Se sono cambiate solo le pagine frontend (senza modifiche al backend):

```bash
ssh -i ~/.ssh/edilflow_vps root@srv1718353.hstgr.cloud \
  'cd /root/edilflow-creative && git pull && docker compose exec nginx nginx -s reload'
```

### Migrazioni database

Se ci sono nuove migrazioni Prisma:

```bash
docker compose exec backend npx prisma migrate deploy
```

---

## Variabili d'ambiente

Crea un file `.env` nella root del progetto (usato da Docker Compose):

```bash
# ── Database ─────────────────────────────────────────
POSTGRES_PASSWORD=<password-sicura>

# ── MinIO (storage video/foto) ───────────────────────
MINIO_ROOT_USER=<utente-minio>
MINIO_ROOT_PASSWORD=<password-minio>

# ── Gemini (analisi video AI) ────────────────────────
GEMINI_API_KEY=<chiave-da-google-ai-studio>

# ── Meta Ads (opzionale, configurabile anche da UI) ──
META_ACCESS_TOKEN=<system-user-token>

# ── Dozzle (log viewer, porta 8080) ──────────────────
DOZZLE_USERNAME=admin
DOZZLE_PASSWORD=<password-dozzle>
```

> **Il token Meta** può essere configurato anche dall'interfaccia web (sezione Impostazioni) senza toccare il `.env`.

---

## Flusso operativo

### Upload e analisi video

1. L'utente carica un video dalla sezione **Libreria** → `+ Nuovo video`
2. Il sistema calcola il fingerprint SHA-256 per evitare duplicati
3. Il video viene salvato su MinIO e l'analisi parte in background:
   - **Gemini** analizza il contenuto: genera descrizione dettagliata, hook, body, CTA, trascrizione audio, suggerisce USP e stagionalità
   - **Face recognition** estrae i frame (3fps), rileva i volti, li clusterizza e li confronta con gli attori nel database
4. Al termine, il video passa in stato **"In revisione"** — l'utente verifica i risultati e conferma o corregge
5. Alla conferma, i nuovi attori vengono creati e il video diventa **"Completato"**

### Integrazione Meta Ads

1. Collegare un cliente a un Ad Account Facebook dalla pagina cliente
2. Il sistema sincronizza le campagne attive dall'API Meta
3. Per ogni campagna nuova, l'utente può:
   - **Analizza e importa** — scarica il video da Facebook, deduplicazione automatica (fingerprint, audio, face), se nuovo lancia l'analisi Gemini
   - **Associa a video esistente** — collega manualmente a un video già in libreria
   - **Ignora** — nasconde la campagna
4. I **KPI** (spend, click, CTR, lead, CPL) vengono letti in tempo reale dall'API Meta e aggregati per video, cliente, attore, USP

### Video suggeriti

Per ogni cliente il sistema propone i migliori video da usare, basandosi su:
- USP compatibili con il cliente
- CPL storico (i video con CPL migliore sono in cima)
- Esclusione dei video già usati dallo stesso cliente
- Penalizzazione dei video già usati in zone geografiche sovrapposte

---

## API Endpoints

Base URL: `http://<IP-VPS>/api`

### Video
| Metodo | Endpoint | Descrizione |
|---|---|---|
| POST | `/videos/upload` | Upload video (multipart: `video` + `name`) |
| GET | `/videos` | Lista video con thumbnail, attori, USP |
| GET | `/videos/:id` | Dettaglio video con dati analisi |
| GET | `/videos/:id/url` | URL temporaneo per playback (1h) |
| GET | `/videos/analysis-status/:id` | Stato analisi (polling) |
| POST | `/videos/:id/confirm` | Conferma revisione |
| POST | `/videos/:id/retry-analysis` | Ripeti analisi fallita |
| POST | `/videos/:id/cancel-analysis` | Annulla analisi (compilazione manuale) |
| PUT | `/videos/:id` | Aggiorna metadati video |
| DELETE | `/videos/:id` | Elimina video + file da storage |

### Attori
| Metodo | Endpoint | Descrizione |
|---|---|---|
| GET | `/actors` | Lista attori con conteggio video |
| POST | `/actors` | Crea attore (multipart: `name` + `photo`) |
| PUT | `/actors/:id` | Aggiorna attore |
| DELETE | `/actors/:id` | Elimina attore + foto da storage |

### USP
| Metodo | Endpoint | Descrizione |
|---|---|---|
| GET | `/usp` | Lista USP con conteggio video |
| POST | `/usp` | Crea USP (`label` + `description`) |
| PUT | `/usp/:id` | Aggiorna USP |
| DELETE | `/usp/:id` | Elimina USP |

### Clienti
| Metodo | Endpoint | Descrizione |
|---|---|---|
| GET | `/clienti` | Lista clienti |
| POST | `/clienti` | Crea cliente (geocoding automatico da indirizzo) |
| PUT | `/clienti/:id` | Aggiorna cliente |
| DELETE | `/clienti/:id` | Elimina cliente |
| GET | `/clienti/:id/video-suggestions` | Video suggeriti per il cliente |

### Meta Ads
| Metodo | Endpoint | Descrizione |
|---|---|---|
| GET | `/meta/ad-accounts` | Ad account Facebook disponibili |
| GET | `/meta/clienti/:id/campaigns` | Campagne per un cliente |
| GET | `/meta/clienti/:id/kpis-timeseries` | KPI giornaliere (grafico) |
| GET | `/meta/clienti-kpis` | KPI aggregate per tutti i clienti |
| GET | `/meta/video-kpis` | KPI aggregate per tutti i video |
| POST | `/meta/campaign-link/:id/link-by-fb-video` | Importa video da Facebook |
| POST | `/meta/campaign-link/:id/link-with-video` | Collega campagna a video esistente |
| PATCH | `/meta/campaign-link/:id` | Cambia stato campagna |

### Impostazioni
| Metodo | Endpoint | Descrizione |
|---|---|---|
| GET | `/settings` | Leggi tutte le impostazioni |
| PUT | `/settings/:key` | Salva un'impostazione |

### Health
| Metodo | Endpoint | Descrizione |
|---|---|---|
| GET | `/health` | Stato del server |

---

## Database

Schema completo in `backend/prisma/schema.prisma`.

| Modello | Descrizione |
|---|---|
| **Video** | Video con metadati, analisi AI, fingerprint dedup, face signature |
| **Actor** | Attori con foto e face embedding 128-dim |
| **USP** | Unique Selling Propositions (many-to-many con Video e Client) |
| **Client** | Clienti con geolocalizzazione, raggio d'azione, budget |
| **VideoActor** | Relazione Video ↔ Actor con confidence |
| **VideoClient** | Relazione Video ↔ Client |
| **MetaCampaignLink** | Decisione utente per campagna FB (pending/linked/ignored) |
| **MetaAdLink** | Tracking ads Facebook per aggregazione KPI |
| **GeoZone** | Zone geografiche per targeting |
| **KPI** | Metriche di performance |
| **AppSetting** | Configurazioni app (key/value) |

---

## Backup

Il database viene backuppato automaticamente con lo script `scripts/backup-postgres.sh`. Per configurare il cron sulla VPS:

```bash
crontab -e
# Aggiungere:
0 3 * * * /root/edilflow-creative/scripts/backup-postgres.sh >> /var/log/edilflow-backup.log 2>&1
```

I backup vengono salvati in `/backups/postgres/` e quelli più vecchi di 7 giorni vengono eliminati automaticamente.

Backup manuale:

```bash
docker compose exec -T postgres pg_dump -U edilflow edilflow > backup_$(date +%Y%m%d).sql
```

Restore:

```bash
cat backup_YYYYMMDD.sql | docker compose exec -T postgres psql -U edilflow edilflow
```

---

## Monitoring

- **Dozzle** — Log viewer dei container Docker, disponibile su `http://<IP-VPS>:8080`
- **Health check** — `GET /health` → `{"status":"ok"}`

---

## Convenzioni per lo sviluppatore

1. **PrismaClient** — Usa il singleton da `src/prisma.ts`, mai `new PrismaClient()`
2. **JSON null** — Per resettare un campo JSON usa `Prisma.DbNull`, mai `undefined`
3. **Validazione** — Usa Zod per validare i body delle request
4. **Storage cleanup** — Ogni `DELETE` deve anche eliminare i file correlati da MinIO
5. **Frontend** — SPA single-file, nessun framework. Scelta deliberata, non debito tecnico
6. **Coerenza UI** — Selezione multipla: sempre dropdown + chip con × (come gli Attori). Vedi `ARCHITETTURA.md` sezione 8
7. **Import** — ESM, no import dinamici tranne eccezioni documentate
8. **Face models** — I modelli ML (~12MB) vanno in `backend/face-models/`, esclusi dal git
