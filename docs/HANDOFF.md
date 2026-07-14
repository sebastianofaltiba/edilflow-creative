# Handoff — stato del progetto (luglio 2026)

Documento di passaggio per chi riprende questo progetto. Copre: cos'è stato fatto, come funziona oggi il sistema, cosa non funziona ancora, cosa manca. Scritto dopo una migrazione completa dello stack (VPS/Docker → Vercel/Supabase) eseguita in sessione autonoma.

## 1. Contesto: perché questa migrazione

Il sistema originale (`backend/` + `frontend/`, ancora presenti in questo repo) girava su un VPS Hostinger in Docker Compose: Express + Prisma + PostgreSQL + MinIO + Nginx. Funzionava, ma:
- Nessuna scalabilità/HA senza intervento manuale sul VPS
- Backup/restore manuali
- Deploy manuale via SSH

È stato deciso di migrare tutto a **Vercel (hosting) + Supabase (Postgres/Auth/Storage)**, mantenendo *esattamente* lo stesso comportamento applicativo e la stessa UI (lift-and-shift), non un redesign. Il dominio target è `app.edilflow.com` (sottodominio dedicato — il dominio principale `edilflow.com` ospita il sito aziendale e non è mai stato toccato).

**Il VPS legacy è ancora vivo** e non è stato spento: è il piano di rollback finché non si è certi che la nuova infrastruttura è stabile al 100%.

## 2. Stato della migrazione: cosa è fatto

- ✅ App Next.js (`web/`) con 33 API route che replicano esattamente i contratti JSON (camelCase) del vecchio backend Express
- ✅ Schema Postgres ricreato su Supabase con Row Level Security nativa per 6 ruoli (`owner`, `admin`, `pm`, `advertiser`, `setter`, `cliente`) — sostituisce il sistema di auth JWT custom che c'era in `backend/`
- ✅ Dati reali migrati 1:1 da Postgres VPS a Supabase (34 clienti, 74 video, zero perdita dati — verificato per conteggio righe)
- ✅ Pipeline video AI riportata su dipendenze compatibili con l'ambiente serverless di Vercel:
  - `ffmpeg` di sistema → **`ffmpeg-static`** (binario bundlato)
  - `@tensorflow/tfjs-node` (bindings nativi, incompatibili con serverless) → **`@tensorflow/tfjs` + `tfjs-backend-wasm`**
  - `tf.node.decodeImage`/`encodeJpeg` (nativo-only) → **`jpeg-js`** (decode/encode manuale)
  - `@vladmandic/face-api` di default richiede `tfjs-node` internamente → si usa l'entry point specifico `@vladmandic/face-api/dist/face-api.node-wasm.js`, verificato richiedere solo `tfjs` + `tfjs-backend-wasm`
- ✅ 67 dei 74 file video migrati da MinIO (VPS) a Supabase Storage, verificati byte-per-byte
- ✅ Dominio `app.edilflow.com` live, HTTPS, login/logout verificati end-to-end
- ✅ `main` è ora la production branch su Vercel (era temporaneamente rotta subito dopo l'import, vedi §5)

## 3. Cosa NON è finito / problemi noti

### 3.1 — 7 video non migrabili senza upgrade Supabase (bloccante, richiede decisione umana)

Il progetto Supabase è sul **piano Free**, che ha un limite fisso di **50MB per upload** su Storage (non configurabile senza passare a Pro). 7 dei 74 video superano questo limite (dai 51MB ai 194MB). Finché non si decide di fare l'upgrade (spesa, quindi mai fatta autonomamente), quei 7 video:
- esistono ancora su MinIO/VPS (non persi)
- non sono su Supabase Storage → nella UI il player per quei video fallisce silenziosamente (richiesta URL firmato → 404/500, gestito con try/catch silenzioso, non rompe la lista)

Elenco (nome, dimensione): `6 mista` 94.7MB, `3 mista` 62.6MB, `7 mista` 80.5MB, `1.2 agos` 54.8MB, `7 agos` 109.8MB, `10 mista` 76.3MB, `5 agos` 69.5MB.

**Per sbloccarli**: upgrade piano Supabase Free→Pro (limite sale a 500GB configurabile), poi ri-eseguire la migrazione solo per questi 7 (lo script usato è descritto in §7, non è stato lasciato come tool riutilizzabile — andrebbe riscritto o recuperato dalla cronologia).

### 3.2 — Riconoscimento volti: si blocca su Vercel Hobby (non completamente risolto)

**Bug trovato e corretto**: `ffmpeg-static` non veniva incluso nel bundle della funzione serverless Vercel (Next.js traccia i file da includere seguendo `import`/`require()`, ma il binario di `ffmpeg-static` viene referenziato solo a runtime tramite un path stringa — invisibile al tracer). Risultato: `spawn ffmpeg ENOENT` in produzione. **Fix**: `outputFileTracingIncludes` in `web/next.config.ts` forza l'inclusione del binario (e, preventivamente, degli stessi asset di `tfjs-backend-wasm` e dei modelli face-api, che hanno lo stesso pattern a rischio).

**Bug NON completamente risolto**: anche con il fix sopra, in due run di test dal vivo l'analisi si è bloccata indefinitamente sullo stato `analyzing` per 9+ minuti (ben oltre il `maxDuration: 300` configurato in `vercel.json`), senza mai scrivere un errore — segno che la funzione viene uccisa da Vercel a metà esecuzione, prima che il blocco `catch` (che scriverebbe `analysis_failed`) possa girare.

**Causa più probabile**: il progetto Vercel è sul piano **Hobby** (1 vCPU, no GPU). Il riconoscimento volti via WASM (CPU-only) è pesante — ogni frame passa per 3 modelli neurali in sequenza (SSD-MobileNet + landmark + recognition). Verificato via lettura del codice sorgente di `tfjs-backend-wasm` che in Node usa correttamente `fs.readFileSync` sincrono (non fetch di rete, quindi non è un problema di rete/CDN) — ma il carico CPU sincrono può bloccare l'event loop abbastanza a lungo da impedire perfino ai timer di sicurezza di scattare in tempo.

**Mitigazioni già applicate** (non confermate empiricamente per mancanza di tempo):
- `FRAMES_PER_SECOND` ridotto da 3 a 1 in `face-recognition.ts` (taglia il carico ~3x)
- Timeout di 150s con `Promise.race` attorno a `detectActorCandidates()` in `trigger-analysis.ts`, per evitare che un riconoscimento lento blocchi anche l'analisi Gemini che segue

**Prossimi passi consigliati per chi riprende**:
1. Verificare se le due mitigazioni sopra bastano (serve un test dal vivo su un video reale dopo il merge della PR — vedi §8)
2. Se ancora insufficiente: il fix più robusto è un controllo di deadline *dentro* il loop di elaborazione frame (non solo attorno all'intera funzione) — vedi il ciclo `for (let i = 0; i < frames.length; i++)` in `face-recognition.ts`, righe ~192-213
3. Alternativa strutturale: upgrade Vercel a Pro (2 vCPU, `maxDuration` fino a 800s con Fluid Compute) — elimina il problema alla radice ma è una spesa

### 3.3 — Video duplicati con lo stesso nome (non è un bug, solo da sapere)

Alcuni video condividono lo stesso "nome display" (es. due video chiamati `6 mista`) ma sono file/creatività distinte con `storage_url` diversi — è la convenzione di naming del progetto (varianti hook/body con stesso base-name), non un problema di integrità dati.

## 4. PR aperte / da mergiare

- **[PR #2](https://github.com/sebastianofaltiba/edilflow-creative/pull/2)** (`fix/ffmpeg-static-tracing` → `main`): contiene tutti i fix di §3.2 (output tracing, timeout, riduzione fps) più questa stessa documentazione. **Da mergiare manualmente da GitHub** — i merge automatici via agente sono deliberatamente bloccati su questo repo (vedi nota sotto).

> **Nota per agenti/AI che lavorano su questo repo**: push diretti su `main` o merge di PR senza un'approvazione umana esplicita e specifica vengono bloccati da un livello di sicurezza dell'harness. Non è un bug da aggirare — è una scelta del proprietario del repo. Le PR vanno create e lasciate lì per il merge manuale, a meno che l'utente non chieda esplicitamente e nominalmente "fai il merge della PR #N".

## 5. Deploy / infrastruttura

| Cosa | Dove |
|---|---|
| Repo GitHub | `sebastianofaltiba/edilflow-creative` |
| Vercel project | `edilflow-creative`, org `ufficio-3986s-projects`, **piano Hobby** |
| Vercel Root Directory | `web` (impostato a livello di progetto, non nel repo) |
| Dominio produzione | `app.edilflow.com` → CNAME su Cloudflare (DNS only, non proxato) verso `dce0bdddd0f37046.vercel-dns-017.com` |
| Supabase project | `ufficio@edilflow.com's Project`, regione `eu-central-1`, **piano Free** |
| Supabase Storage bucket | `edilflow-videos` |
| VPS legacy (ancora live) | Hostinger, `srv1718353.hstgr.cloud` (root via SSH, chiave in `~/.ssh/edilflow_vps` sulla macchina di sviluppo — non nel repo) |

**Storico incidente di deploy**: il primissimo import su Vercel ha fatto auto-deploy da `main` con Root Directory vuota → 404 (perché all'epoca `main` non conteneva ancora `web/`, solo il branch feature). Risolto impostando Root Directory = `web` nelle Project Settings. Da sapere se si vede uno storico di deployment falliti nei log Vercel.

**Attenzione a `outputFileTracingRoot`**: un tentativo precedente di impostarlo esplicitamente in `next.config.ts` (per silenziare un warning innocuo) ha rotto il packaging dell'output su Vercel (`ENOENT .next/package.json`). Commento di avviso lasciato inline nel file — non toccare senza capire bene l'interazione con la Root Directory del progetto Vercel.

## 6. Modello dati (schema attuale, Supabase)

Migrazioni in `supabase/migrations/`, applicate in ordine (0001→0008). Tabelle principali:

- `pods` — solo `id`, `name`. Infrastruttura minima per organizzare account staff, non ancora collegata a un vero flusso di assegnazione (vedi §9)
- `geo_zones` — zone geografiche per targeting/esclusività creatività
- `clients` — clienti agenzia: referente, PM (testo libero, non FK), setter (testo libero, non FK), indirizzo, lat/lon, raggio, budget, account Meta collegato, `pod_id`, `geo_zone_id`
- `profiles` — utenti applicativi: `ruolo` (enum: owner/admin/pm/advertiser/setter/cliente), `pod_id`, `client_id` (per il ruolo cliente)
- Libreria creativa: `videos`, `hooks`, `actors`, `usps` + tabelle di relazione (`video_usps`, `video_actors`, ecc. — vedi `0005_creative_library.sql`)
- `meta_campaign_links`, `meta_ad_links` — collegamento campagne/ad Facebook a video/clienti
- `app_settings` — key/value per config (token Meta, token GHL, ecc.)

**RLS**: ogni tabella ha policy basate su `public.current_role()` / `public.is_owner_or_admin()` / `public.current_pod_id()` (helper in `0001_helpers.sql`). Trigger anti-escalation su `profiles` per impedire che un utente si auto-promuova (bypassato correttamente solo per connessioni dirette non-Auth, es. psql da admin).

**Non esistono** (vedi §9 per il perché): tabella `leads`, campi calendario Google sui clienti, tabella rate/pagamenti.

## 7. Cosa NON documentare ulteriormente qui

Lo script di migrazione bulk dei video (MinIO → Supabase Storage) e i test di verifica pipeline sono stati eseguiti come script temporanei in sessione (bash + node one-off via SSH), non salvati come tool permanenti nel repo. Se serve rifare la migrazione per gli ultimi 7 video, va riscritto da zero seguendo lo stesso pattern: `docker exec` sul container backend del VPS (ha già le credenziali MinIO in env) per leggere l'oggetto via `@aws-sdk/client-s3`, poi upload su Supabase Storage via REST API (`POST /storage/v1/object/{bucket}/{path}` con header `apikey`+`Authorization`+`x-upsert: true`).

## 8. Come testare il riconoscimento volti dopo il merge di PR #2

1. Login su `app.edilflow.com` come owner
2. Aprire un video già completato, notare l'id dall'URL o dal DB
3. Da console browser (sessione autenticata, cookie già presenti):
   ```js
   fetch('/api/videos/<ID>/retry-analysis', { method: 'POST' }).then(r => r.json()).then(console.log)
   ```
4. Pollare lo stato: `GET /api/videos/analysis-status/<ID>` oppure via Supabase REST diretto su `videos` (richiede `SUPABASE_SERVICE_ROLE_KEY`)
5. Esito atteso: `pending_review` con `analysis_data.candidates` popolato (anche vuoto se il timeout di sicurezza è scattato — non è un fallimento, solo assenza di candidati volto)
6. Se resta bloccato su `analyzing` per >5 minuti: il problema di §3.2 non è risolto, serve il fix in-loop menzionato lì

## 9. Il documento `crm-edilflow-design.md` — cosa è, cosa NON è ancora

C'è un file `docs/specs/2026-07-10-crm-design-roadmap.md` (design spec, datato 10 luglio) che descrive una visione molto più ampia: un vero e proprio **CRM di gestione lead** con funnel completo (lead → chiamata → fissato → sopralluogo → chiuso), integrazione Google Calendar, gestione contratti/rate di pagamento, dashboard per ruolo con metriche di business (churn, LTV, health score cliente), motore di esclusività geografica delle creatività generalizzato.

**Nulla di questo è implementato.** Quello che esiste oggi (`web/`) è **solo** la migrazione 1:1 del sistema esistente descritto nella sezione 3 di quel documento (Hook/Body/Attori/USP/Clienti/Impostazioni) sul nuovo stack Vercel/Supabase — non un'estensione verso il CRM.

Le uniche fondamenta già in posto verso quella visione più ampia:
- Lo schema `profiles.ruolo` supporta già i 6 ruoli previsti dal design (owner/admin/pm/advertiser/setter/cliente) con RLS funzionante
- Esiste una tabella `pods` (minimale: solo nome) e `clients.pod_id`
- Il "motore video suggeriti" per esclusività geografica (sezione 8 del design) esiste già nel sistema attuale in forma più semplice (era già nel sistema legacy, non toccato dalla migrazione)

Tutto il resto — tabella `leads`, integrazione Google Calendar, rate di pagamento, dashboard aggregate per ruolo, business metrics (churn/LTV/health score) — è **da costruire da zero**. Se questo è il prossimo obiettivo, quel documento è il punto di partenza corretto per una fase di brainstorming/planning (non per implementazione diretta: è uno spec di design, non un piano di implementazione task-by-task).
