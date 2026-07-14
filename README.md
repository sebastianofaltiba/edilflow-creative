# EdilFlow

Piattaforma interna per la gestione della libreria video creativi nel settore edile, con analisi AI automatica e tracking KPI da Facebook Ads.

> **⚠️ Migrazione in corso (luglio 2026).** Questo repo contiene DUE stack:
> - **`web/`** — lo stack **attivo**, in produzione su Vercel + Supabase. È qui che va tutto il lavoro nuovo.
> - **`backend/` + `frontend/` + `docker-compose.yml`** — lo stack **legacy**, Express + Prisma + PostgreSQL + MinIO su VPS Hostinger. Ancora *live* (non ancora spento) ma **deprecato**: non riceve più modifiche, tenuto solo come riferimento/rollback finché la migrazione non è chiusa al 100%.
>
> Per tutti i dettagli sulla migrazione (perché, come, cosa resta da fare) vedi **[`docs/HANDOFF.md`](docs/HANDOFF.md)** — è il documento da leggere per primo se stai riprendendo questo progetto.

## Cosa fa

- **Libreria video** — Carica video pubblicitari, li analizza automaticamente con Gemini AI (descrizione, hook, body, CTA, trascrizione audio) e li cataloga per USP, stagionalità e attori
- **Riconoscimento attori** — Identifica automaticamente i volti nei video tramite face recognition (SSD MobileNet + face-api, backend WASM) e li associa agli attori già presenti nel database
- **Gestione USP** — Catalogo centralizzato delle Unique Selling Propositions. Gemini suggerisce automaticamente le USP più adatte durante l'analisi
- **Gestione clienti** — Anagrafica clienti con geolocalizzazione, mappa interattiva e raggio d'azione
- **Integrazione Meta Ads** — Collegamento ad account Facebook, sync campagne, import video da FB con deduplicazione 3-layer, KPI in tempo reale (spend, click, CTR, lead, CPL)
- **Video suggeriti** — Per ogni cliente, ranking automatico dei video migliori basato su CPL storico, USP compatibili e sovrapposizione geografica
- **Integrazione GoHighLevel** — Conteggio appuntamenti da calendari GHL collegati

## Stack attivo (`web/`)

| Layer | Tecnologia |
|---|---|
| Framework | Next.js 16 (App Router, Turbopack) |
| Hosting | Vercel (piano Hobby) |
| Database + Auth + Storage | Supabase (Postgres, Auth, Storage, Row Level Security) |
| AI video | Google Gemini Flash (Files API) |
| Face recognition | `@vladmandic/face-api` (build node-wasm) + `@tensorflow/tfjs` + `tfjs-backend-wasm` + `ffmpeg-static` |
| Frontend | `web/public/index.html` — SPA single-file, vanilla JS + Tailwind (lift-and-shift dal vecchio frontend, invariata nella UI) |

Dettagli di setup, variabili d'ambiente, deploy: vedi **[`web/README.md`](web/README.md)**.

## Documentazione

| Documento | Contenuto |
|---|---|
| **[`docs/HANDOFF.md`](docs/HANDOFF.md)** | **Punto di partenza per uno sviluppatore nuovo.** Architettura corrente, come funziona ogni sottosistema, problemi noti, lavoro rimasto |
| [`web/README.md`](web/README.md) | Setup locale, variabili d'ambiente, deploy, struttura codice, API routes |
| [`docs/specs/2026-07-10-crm-design-roadmap.md`](docs/specs/2026-07-10-crm-design-roadmap.md) | Design spec del CRM lead-management completo (pods, funnel lead, calendar, pagamenti). **Non ancora implementato** — è la roadmap futura, con nota su cosa esiste già e cosa manca |
| [`docs/checklist-import-clienti.md`](docs/checklist-import-clienti.md) | Checklist operativa per l'inserimento di un nuovo cliente |
| [`docs/IDEA-nomenclatura-ads.md`](docs/IDEA-nomenclatura-ads.md) | Note su convenzioni di naming per campagne Meta |
| `ARCHITETTURA.md`, `IMPLEMENTATION_SPEC.md`, `EdilFlow_Creative_Brief.md` | Documenti **storici** del sistema legacy (VPS/Express/Prisma). Validi solo per `backend/`+`frontend/`, superati per `web/` |

## Stack legacy (`backend/` + `frontend/`, deprecato)

Ancora live sul VPS ma non più il target di sviluppo. Vedi `ARCHITETTURA.md` e `IMPLEMENTATION_SPEC.md` per i dettagli originali se serve consultarlo. In sintesi: Node/Express + Prisma + PostgreSQL + MinIO + Nginx, tutto in Docker Compose su VPS Hostinger (`srv1718353.hstgr.cloud`).
