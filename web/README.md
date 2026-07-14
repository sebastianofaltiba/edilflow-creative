# EdilFlow — web (stack attivo)

App Next.js su Vercel + Supabase. Sostituisce lo stack legacy Express/Prisma/VPS (`../backend`, `../frontend`) mantenendo lo stesso comportamento applicativo e la stessa UI.

Per il contesto completo della migrazione (perché, come, problemi noti) leggi prima **[`../docs/HANDOFF.md`](../docs/HANDOFF.md)**.

## Setup locale

```bash
cd web
npm install
cp .env.example .env.local   # poi compila le variabili, vedi sotto
npm run dev
```

Apri [http://localhost:3000](http://localhost:3000).

> **Nota:** questo progetto Next.js ha delle differenze rispetto alle versioni che conosci — leggi `AGENTS.md` in questa cartella e la doc locale in `node_modules/next/dist/docs/` prima di scrivere codice, specialmente su config (`next.config.ts`) e route handler.

## Variabili d'ambiente

| Variabile | Dove si trova | Usata per |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase → Project Settings → API | Client Supabase (browser + server) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase → Project Settings → API | Client Supabase, rispetta RLS |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API | **Non usata dall'app runtime** (nessun riferimento in `src/`) — riservata a script di manutenzione/migrazione one-off (bypassa RLS). Tienila comunque nel `.env.local`, non committarla mai |
| `GEMINI_API_KEY` | Google AI Studio | Analisi video (`src/lib/video/gemini.ts`) |
| `META_ACCESS_TOKEN` | Meta Business (System User token, permessi `ads_read` + `business_management`) | Fallback per l'integrazione Meta Ads — normalmente il token si configura da UI (Impostazioni) e viene salvato in `app_settings`, questa env var serve solo come default/seed |

Il token **GoHighLevel** (per `/api/ghl/*`) **non** è una env var: si configura da UI e viene salvato nella tabella `app_settings` (chiave `ghlAccessToken`).

## Deploy (Vercel)

- Progetto Vercel: `edilflow-creative`, org `ufficio-3986s-projects`
- **Root Directory** del progetto Vercel = `web` (obbligatorio, altrimenti Vercel non trova l'app)
- Production Branch = `main`, dominio `app.edilflow.com` (CNAME su Cloudflare, DNS only — non proxato)
- Le env var vanno impostate su Vercel → Project Settings → Environment Variables (Production + Preview)
- Ogni push su un branch crea automaticamente un Preview Deployment — utile per testare fix prima del merge su `main`

Deploy manuale non serve: basta pushare su `main` (o mergiare una PR su `main`) e Vercel builda/deploya da solo.

## Struttura

```
web/
├── next.config.ts              # ⚠️ vedi commenti inline: outputFileTracingIncludes
│                                #    necessario per binari nativi (ffmpeg-static, tfjs-wasm,
│                                #    face-models) — Vercel non li traccia altrimenti
├── vercel.json                 # maxDuration estesi per le route pesanti (upload, retry-analysis)
├── public/
│   └── index.html              # SPA completa (lift-and-shift dal frontend legacy)
├── src/
│   ├── face-models/            # Modelli ML face-api (~12MB, COMMITTATI in git — eccezione
│   │                            #   al .gitignore, servono a runtime su Vercel)
│   ├── app/
│   │   ├── api/                # Route handler = "backend" (33 route, elenco sotto)
│   │   └── layout.tsx / page.tsx
│   └── lib/
│       ├── api-auth.ts         # requireAuth()/requireRole() — usato da ogni route API
│       ├── clienti-helpers.ts
│       ├── meta-helpers.ts
│       ├── storage.ts          # Wrapper Supabase Storage (upload/download/signed URL)
│       ├── supabase/
│       │   ├── client.ts       # createBrowserClient — usato SOLO lato browser
│       │   └── server.ts       # createServerClient (cookie-based) — usato nelle API route
│       └── video/
│           ├── deduplication.ts    # Dedup 3-layer (byte fingerprint, audio, volto)
│           ├── face-recognition.ts # Face detection + clustering + matching (WASM)
│           ├── gemini.ts           # Analisi video con Gemini Files API
│           └── trigger-analysis.ts # Orchestratore: chiama face-recognition + gemini,
│                                    #   scrive risultato su videos.analysis_data
└── package.json
```

## API routes

Tutte sotto `/api`, tutte protette da `requireAuth()`/`requireRole()` (`src/lib/api-auth.ts`), stesso contratto JSON (camelCase) del vecchio backend Express.

| Area | Route |
|---|---|
| **Video** | `GET/POST /videos`, `GET/PUT/DELETE /videos/[id]`, `GET /videos/[id]/url`, `GET /videos/analysis-status/[id]`, `POST /videos/[id]/confirm`, `POST /videos/[id]/retry-analysis`, `POST /videos/[id]/cancel-analysis`, `POST /videos/upload` |
| **Attori** | `GET/POST /actors`, `PUT/DELETE /actors/[id]` |
| **USP** | `GET/POST /usp`, `PUT/DELETE /usp/[id]` |
| **Clienti** | `GET/POST /clienti`, `PUT/DELETE /clienti/[id]`, `GET /clienti/geocode-suggest`, `POST /clienti/[id]/geocode`, `GET /clienti/[id]/video-suggestions` |
| **Hook** | `GET/POST /hooks`, `PUT/DELETE /hooks/[id]`, `GET /hooks/[id]/video` |
| **Meta Ads** | `GET /meta/adaccounts`, `GET /meta/adaccounts/[id]/campaigns`, `GET /meta/campaigns/[id]/adsets`, `GET /meta/adsets/[id]/ads`, `GET /meta/videos/[id]/source`, `GET/PATCH /meta/campaign-link/[fbCampaignId]`, `POST /meta/campaign-link/[fbCampaignId]/link-by-fb-video`, `POST /meta/campaign-link/[fbCampaignId]/link-with-video`, `GET /meta/videos-kpis`, `GET /meta/clienti-kpis`, `GET /meta/clienti/[clientId]/kpis-timeseries` |
| **GoHighLevel** | `GET /ghl/calendars`, `GET /ghl/appointments-count` |
| **Impostazioni** | `GET/PUT /settings/meta-token` |

## Pipeline video (upload → analisi)

1. Upload (`POST /videos/upload` o import da Meta) → file salvato su Supabase Storage, bucket `edilflow-videos`
2. `after()` (Next.js, background task post-response) chiama `triggerAnalysis()` che:
   - scarica il video con signed URL
   - **face recognition**: `ffmpeg-static` estrae frame (1fps), `face-api` + `tfjs-backend-wasm` rileva/clusterizza volti, li confronta con gli attori esistenti — **con timeout di sicurezza di 150s**, se troppo lento salta i candidati piuttosto che bloccare tutto (vedi problemi noti in `docs/HANDOFF.md`)
   - **Gemini**: analizza il video (descrizione, hook, body, CTA, trascrizione, USP/stagionalità suggerite)
3. Risultato scritto in `videos.analysis_data`, stato passa a `pending_review`
4. L'utente rivede/conferma dalla UI → stato `completed`

## Convenzioni

Stesse del sistema legacy dove applicabile (vedi `../ARCHITETTURA.md` sezione 8 per i pattern UI):

1. Ogni route API usa `requireAuth()`/`requireRole()` da `api-auth.ts` — mai bypassare
2. Storage: ogni cancellazione deve rimuovere anche il file da Supabase Storage
3. Import ESM
4. Frontend `public/index.html` resta single-file vanilla JS — scelta deliberata ereditata dal legacy, non toccare la struttura senza motivo
