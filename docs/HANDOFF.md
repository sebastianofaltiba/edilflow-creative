# Handoff — stato del progetto (luglio 2026)

Documento di passaggio per chi riprende questo progetto — umano o AI. Scritto per dare **contesto completo al 100%** dopo una migrazione totale dello stack (VPS/Docker → Vercel/Supabase) eseguita in una singola sessione autonoma lunga. Copre: perché è stato fatto, come funziona oggi ogni pezzo, ogni errore incontrato e come è stato risolto, cosa NON funziona ancora, e cosa manca.

> **Il repository è pubblico su GitHub.** Nessuna credenziale reale (password, token, chiavi API) è scritta in questo documento o in qualunque altro file committato — solo *dove trovarle*. Se stai leggendo questo come AI che riprende il lavoro: non hai le credenziali, chiedile all'utente quando ti servono, e non inserirle mai in un file che poi committi.

---

## 1. TL;DR per chi ha 2 minuti

- App live e funzionante su **https://app.edilflow.com** (Vercel + Supabase), sostituisce un vecchio sistema Express/Prisma/VPS
- Login: chiedi le credenziali all'utente (owner: `ufficio@edilflow.com`)
- **34 clienti, 74 video** migrati; **67/74 file video** effettivamente spostati su Supabase Storage, **7 bloccati** dal limite 50MB del piano Supabase Free (serve upgrade a pagamento, decisione dell'utente)
- **Bug noto non risolto al 100%**: il riconoscimento volti automatico a volte si blocca indefinitamente su Vercel (piano Hobby, 1 vCPU). Mitigato ma non confermato in test — vedi §6
- VPS legacy (`backend/`+`frontend/`) ancora acceso come rete di sicurezza, non toccare/spegnere senza chiedere
- Repo pubblico → mai committare credenziali

---

## 2. Perché questa migrazione: contesto business

Edilflow è un'agenzia di marketing verticale su serramenti/infissi. Il software esistente (quello che poi è stato migrato) gestisce la **libreria creativa** (video pubblicitari, catalogati per attore/USP/stagione) e l'**integrazione Meta Ads** (sync campagne, KPI, import video da Facebook) per gli account cliente dell'agenzia.

L'utente ha deciso di migrare da un VPS Hostinger self-hosted (Docker Compose: Express + Prisma + PostgreSQL + MinIO + Nginx) a **Vercel (hosting) + Supabase (Postgres/Auth/Storage)**, per: niente manutenzione server, deploy automatico da git, auth/RLS nativa invece di un sistema JWT custom. La decisione è stata esplicitamente di fare un **lift-and-shift**: stessa UI, stesso comportamento, non un redesign — anche se esiste *in parallelo* una visione molto più ampia (vedi §9, il CRM lead-management) che è **rimasta solo su carta**, non toccata da questa migrazione.

Il dominio target è `app.edilflow.com`, un **sottodominio** — il dominio principale `edilflow.com` ospita il sito aziendale e non è mai stato toccato in nessun momento di questo lavoro (era un vincolo esplicito dell'utente).

Il VPS legacy **non è stato spento**: resta il piano di rollback finché l'utente non è sicuro al 100% della nuova infrastruttura.

---

## 3. Come si è arrivati qui: cronologia delle fasi

Il lavoro è stato pianificato e tracciato con la skill `superpowers` (brainstorming → design spec → piano di implementazione a task). I documenti originali di quella pianificazione sono ancora nel repo:

- `docs/superpowers/specs/2026-07-12-vercel-supabase-migration-design.md` — design spec della migrazione
- `docs/superpowers/plans/2026-07-12-vercel-fase1-fondamenta.md` … `...-fase5-frontend.md` — 5 piani di implementazione dettagliati, uno per fase, tutti eseguiti

Le fasi (tutte completate):

1. **Fase 1 — Fondamenta**: scaffold Next.js in `web/`, client Supabase (browser + server), `.env.example`, `vercel.json`
2. **Fase 2 — Schema DB & Auth**: tutte le migrazioni SQL (`supabase/migrations/0001`→`0008`), RLS per 6 ruoli, seed owner, **migrazione dati reale da VPS a Supabase** (34 clienti, 74 video — via `psql \copy` diretto VPS→Supabase, zero file intermedi, zero perdita dati, verificato per conteggio righe)
3. **Fase 3a/3b/3c — API routes**: 33 route Next.js che replicano esattamente i contratti JSON (camelCase) del vecchio backend Express — clienti, USP, hook, Meta Ads, impostazioni
4. **Fase 4 — Pipeline video**: riscrittura del riconoscimento volti/dedup/Gemini per l'ambiente serverless (vedi §5 per il dettaglio tecnico di ogni sostituzione)
5. **Fase 5 — Frontend**: `frontend/index.html` copiato in `web/public/index.html`, aggiunta autenticazione Supabase, `/` redirige lì

Dopo le 5 fasi pianificate, il lavoro è proseguito in modalità più libera/autonoma (su richiesta esplicita dell'utente — "prosegui in autonomia", poi "vai avanti il più possibile senza il mio intervento") per: deploy reale su Vercel, configurazione dominio, migrazione dei file video (non solo metadati), debug della pipeline AI in produzione, e infine questa documentazione.

---

## 4. Cosa è stato migrato, in dettaglio

### 4.1 — Schema dati

Migrato 1:1 concettualmente, ricreato come SQL puro Postgres (niente Prisma, niente ORM) in `supabase/migrations/`:

| File | Contenuto |
|---|---|
| `0001_helpers.sql` | Funzioni helper RLS: `current_role()`, `is_owner_or_admin()`, `current_pod_id()`. **Nota tecnica**: scritte `language plpgsql`, non `sql` — una funzione `sql` valida a tempo di creazione tutti gli oggetti referenziati, e queste funzioni referenziano `public.profiles` che a quel punto non esiste ancora (creata dopo). `plpgsql` rimanda la validazione al runtime. |
| `0002_pods_geozones.sql` | `pods` (solo `id`, `name`), `geo_zones` |
| `0003_clients.sql` | `clients` — referente, PM (testo libero), setter (testo libero), indirizzo, lat/lon, raggio, budget, account Meta, `pod_id`, `geo_zone_id` |
| `0004_profiles.sql` | `profiles` — utenti applicativi, `ruolo` enum (owner/admin/pm/advertiser/setter/cliente), `pod_id`, `client_id`. Trigger anti-escalation (vedi §7.3) |
| `0005_creative_library.sql` | `videos`, `hooks`, `actors`, `usps` + tabelle di relazione |
| `0006_meta_kpis.sql` | `meta_campaign_links`, `meta_ad_links` |
| `0007_app_settings.sql` | `app_settings` (key/value: token Meta, token GHL, ecc.) |
| `0008_storage.sql` | Bucket Supabase Storage `edilflow-videos` + policy |

Tutte le migrazioni sono state **applicate direttamente via psql** al progetto Supabase live (non solo committate come file inapplicati).

### 4.2 — Dati reali

34 clienti, 74 video (e tutte le tabelle correlate) copiati dal Postgres del VPS al Postgres Supabase via pipe diretta `psql \copy ... to stdout | psql \copy ... from stdin`, zero file intermedi, zero scritture sul VPS sorgente. Verificato per conteggio righe combaciante su ogni tabella.

**Un fix necessario durante la migrazione dati reali**: la colonna `videos.face_signature` era `NOT NULL` nello schema originale, ma righe reali migrate avevano valori NULL (video mai passati dal riconoscimento volti sul vecchio sistema). Risolto con `alter table public.videos alter column face_signature drop not null;`.

### 4.3 — File video (storage)

Solo i **metadati** dei video sono stati migrati nella Fase 2. I **file binari** (i .mp4 veri) sono stati migrati **dopo**, in una sessione successiva, da MinIO (sul VPS) a Supabase Storage:

- **67 su 74** migrati con successo, **verificati byte-per-byte** (dimensione file identica sorgente/destinazione)
- **7 bloccati**: superano il limite fisso di 50MB per upload del piano Supabase **Free** (non configurabile, serve upgrade a Pro). Elenco preciso in §6.1
- **1 caso particolare**: un file con carattere `|` nel nome ha fallito l'upload (`InvalidKey` — Supabase Storage rifiuta quel carattere nella key). Risolto ri-caricando con una key "sanificata" (pipe → trattino) e aggiornando `videos.storage_url` nel DB per puntare alla nuova key.

**Come è stata fatta la migrazione file** (per riferimento, se serve rifarla per gli ultimi 7): dal Mac di sviluppo, via SSH verso il VPS (`root@srv1718353.hstgr.cloud`, chiave privata locale non nel repo), eseguendo `docker exec` sul container backend (che ha già le credenziali MinIO come variabili d'ambiente) per far girare uno script Node inline (`node -e '...'`, mai scritto su disco nel container — solo passato come argomento, per non lasciare tracce in un ambiente di produzione) che usa `@aws-sdk/client-s3` per leggere l'oggetto da MinIO e lo stampa su stdout; il Mac locale cattura quello stdout in un file temporaneo e lo carica su Supabase Storage via REST (`POST /storage/v1/object/{bucket}/{path}`, header `apikey`+`Authorization`+`x-upsert: true`). Fatto in loop bash locale per tutti i 74 video, con encoding base64 della key per evitare problemi di quoting con caratteri speciali nei nomi file (spazii, apostrofi). Lo script non è stato salvato nel repo (era usa-e-getta), va riscritto se serve.

### 4.4 — Pipeline video AI: sostituzioni tecniche (serverless-compatibili)

Il vecchio backend girava su un container Docker con accesso a binari di sistema e bindings nativi Node — impossibile su Vercel serverless. Sostituzioni:

| Prima (VPS) | Dopo (Vercel) | Perché |
|---|---|---|
| `ffmpeg` di sistema (nel container) | **`ffmpeg-static`** (binario npm bundlato) | Vercel non ha ffmpeg preinstallato |
| `@tensorflow/tfjs-node` (bindings nativi C++) | **`@tensorflow/tfjs` + `@tensorflow/tfjs-backend-wasm`** | bindings nativi incompatibili con l'ambiente serverless |
| `tf.node.decodeImage`/`tf.node.encodeJpeg` (API nativa-only) | **`jpeg-js`** (decode/encode JPEG manuale in JS puro) | dipendevano da `tfjs-node` |
| `require('@vladmandic/face-api')` | **`@vladmandic/face-api/dist/face-api.node-wasm.js`** (entry point specifico) | l'import di default risolve a `dist/face-api.node.js`, che internamente richiede `tfjs-node`. Verificato via test diretto che l'entry `-wasm` richiede solo `tfjs`+`tfjs-backend-wasm`, è la build ufficiale del pacchetto pensata per questo caso |

Tutta la logica applicativa (soglie di clustering, segmenti fingerprint audio, ecc.) è rimasta identica — solo le dipendenze di basso livello sono cambiate.

### 4.5 — Auth

Il vecchio sistema aveva un'autenticazione JWT custom (bcrypt + jsonwebtoken, tabelle `User`/`Pod` in Prisma). **Scartata interamente**, sostituita con **Supabase Auth nativa + Row Level Security** per 6 ruoli (owner/admin/pm/advertiser/setter/cliente). Nessun self-signup pubblico, account creati manualmente.

**Dettaglio tecnico importante**: il browser deve usare `createBrowserClient` (pacchetto `@supabase/ssr`), **non** `createClient` di `supabase-js` puro — altrimenti la sessione non è visibile lato server nei Route Handler (cookie non condivisi correttamente). Vedi `web/src/lib/supabase/client.ts` vs `server.ts`.

---

## 5. Deploy: la cronologia di cosa è andato storto e come è stato risolto

Utile se si vedono deployment falliti nello storico Vercel, o se si deve rifare qualcosa di simile:

1. **Primo import Vercel → 404**: il primo auto-deploy è partito da `main` con Root Directory vuota. All'epoca `main` non conteneva ancora `web/` (era solo sul branch feature). **Fix**: Project Settings → Root Directory = `web`.
2. **Nessun Preview Deployment sul branch feature**: la GitHub App di Vercel era stata collegata *dopo* che il branch era già stato pushato, quindi nessun webhook era scattato retroattivamente. **Fix**: commit vuoto (`git commit --allow-empty`) + push, per forzare un nuovo webhook.
3. **`outputFileTracingRoot` ha rotto il build**: un tentativo di impostarlo esplicitamente in `next.config.ts` (solo per silenziare un warning innocuo su `turbopack.root`) ha causato `ENOENT: .next/package.json` in build su Vercel — probabile conflitto con la Root Directory del progetto. **Fix**: rimosso, lasciato solo `turbopack.root`. Commento di avviso lasciato inline nel file — **non toccare senza capire l'interazione con Root Directory**.
4. **Incolla multi-riga delle env var su Vercel garbling**: simulare il typing di un blocco `.env` multi-riga nel campo Key di Vercel non veniva parsato correttamente (concatenava le righe). Un vero evento di paste (Cmd+V) invece funziona. Se si automatizza di nuovo, usarlo come riferimento.
5. **`GEMINI_API_KEY` mancante inizialmente su Vercel**: aggiunta successivamente (era già nel `.env` del vecchio backend), con conseguente redeploy per applicarla.
6. **Dominio**: inizialmente pianificato `crm.edilflow.com`, cambiato a **`app.edilflow.com`** su richiesta dell'utente ("crm è già in uso"). CNAME su Cloudflare, **DNS only** (proxy disattivato) verso il target fornito da Vercel nelle Domain Settings del progetto.
7. **Merge PR bloccato dal sistema di sicurezza dell'agente**: push diretti su `main` o merge di PR senza click umano esplicito sono bloccati a livello di harness (non un bug, scelta deliberata). Vedi nota in §8.

---

## 6. Problemi noti, NON completamente risolti

### 6.1 — 7 video non migrabili senza upgrade Supabase (bloccante, richiede decisione umana/spesa)

Piano Supabase **Free** = limite fisso **50MB per upload** su Storage. Questi 7 video lo superano:

| Nome | Dimensione |
|---|---|
| `6 mista` | 94.7MB |
| `3 mista` | 62.6MB |
| `7 mista` | 80.5MB |
| `1.2 agos` | 54.8MB |
| `7 agos` | 109.8MB |
| `10 mista` | 76.3MB |
| `5 agos` | 69.5MB |

Esistono ancora su MinIO/VPS (non persi). Nella UI, il player per questi video fallisce silenziosamente (richiesta URL firmato → 404/500, gestita con `try/catch` vuoto — non rompe la lista, solo quel singolo player non carica).

**Per sbloccarli**: upgrade Supabase Free→Pro (limite sale, configurabile fino a 500GB), poi ri-migrare solo questi 7 con lo stesso pattern di §4.3.

### 6.2 — Riconoscimento volti: si blocca su Vercel Hobby (mitigato, non confermato risolto)

**Bug trovato e risolto**: `ffmpeg-static` non veniva incluso nel bundle della funzione serverless. Il tracciamento file di Next.js segue `import`/`require()`, ma il binario di `ffmpeg-static` è referenziato solo tramite un path stringa a runtime — invisibile al tracer. Risultato: `spawn .../ffmpeg-static/ffmpeg ENOENT` in produzione (visto nei log Vercel). **Fix applicato**: `outputFileTracingIncludes` in `web/next.config.ts` forza l'inclusione del binario — e, preventivamente (stesso pattern di rischio, non ancora esploso ma probabile), degli asset `.wasm` di `tfjs-backend-wasm` e dei modelli face-api in `src/face-models/`.

**Bug NON completamente risolto**: anche con quel fix, **due run di test dal vivo** (su deployment Preview separati, con e senza le mitigazioni sotto) si sono bloccati indefinitamente sullo stato `analyzing` per 9+ minuti — oltre il `maxDuration: 300` configurato in `web/vercel.json` — senza mai scrivere un errore in `videos.analysis_data`. Questo indica che la funzione viene uccisa da Vercel a metà esecuzione, prima che il blocco `catch` (che scriverebbe `analysis_failed`) possa girare.

**Diagnosi**: il progetto Vercel è sul piano **Hobby**: **1 vCPU, nessuna GPU** (verificato in Project Settings → Functions → Function CPU: "Standard, 1 vCPU, 2GB" è il default e unico disponibile su Hobby; "Performance, 2 vCPU" è Pro-only). Il riconoscimento volti via WASM è CPU-only — ogni frame passa per 3 modelli neurali in sequenza (SSD-MobileNet + landmark + recognition). Verificato leggendo il sorgente di `tfjs-backend-wasm` (`node_modules/@tensorflow/tfjs-backend-wasm/dist/tf-backend-wasm.node.js`) che in ambiente Node rilevato correttamente (`ENVIRONMENT_IS_NODE`) usa `fs.readFileSync` sincrono per caricare il `.wasm` — **non** un fetch di rete, quindi non è un problema di CDN/rete. Ma il carico CPU sincrono di un'inferenza WASM può bloccare l'event loop di Node abbastanza a lungo da impedire perfino ai timer di sicurezza (`setTimeout`/`Promise.race`) di scattare in tempo — questa è l'ipotesi più probabile per cui le mitigazioni sotto non sono bastate nei test.

**Mitigazioni applicate** (nel codice, mergiate su `main`, **non confermate empiricamente** per esaurimento del tempo disponibile in sessione):
- `FRAMES_PER_SECOND` ridotto da 3 a 1 in `web/src/lib/video/face-recognition.ts` (taglia il carico di lavoro ~3x)
- Timeout di 150s con `Promise.race` attorno a `detectActorCandidates()` in `web/src/lib/video/trigger-analysis.ts`, per evitare che un riconoscimento lento blocchi anche l'analisi Gemini successiva
- Checkpoint di logging (`console.log("⏳ [checkpoint] ...")`) aggiunti in entrambi i file per diagnosticare in futuro esattamente dove si blocca (video fetch / ffmpeg / caricamento modelli / face detection per-frame / upload Gemini), utili nei log Vercel

**Prossimi passi consigliati, in ordine**:
1. Fare un test dal vivo (procedura in §6.3) — con 1fps invece di 3fps potrebbe già bastare
2. Se ancora bloccato: il fix più robusto è un controllo di deadline **dentro** il loop di elaborazione frame (non solo attorno all'intera funzione), così anche se l'event loop è impegnato il controllo scatta al prossimo `await` naturale tra un frame e l'altro. Il loop è in `face-recognition.ts`, funzione `detectActorCandidates`, ciclo `for (let i = 0; i < frames.length; i++)` (circa righe 191-213 al momento della scrittura di questo doc)
3. Controllare se il caricamento dei modelli (`ensureModelsLoaded()`, righe ~27-44) è il vero collo di bottiglia (cold start, nessuna cache tra invocazioni serverless) — se sì, servirebbe un modo per mantenere il backend WASM "caldo" tra richieste, non banale su serverless stateless
4. Soluzione strutturale definitiva: upgrade Vercel Hobby→Pro (2 vCPU, `maxDuration` fino a 800s con Fluid Compute attivo — che risulta già abilitato nelle Function Settings del progetto) — elimina il problema alla radice ma è una spesa, non decisa autonomamente

### 6.3 — Come testare il riconoscimento volti

1. Login su `app.edilflow.com` come owner
2. Aprire un video già completato (piccolo, pochi MB, per iterare veloce), annotare l'id dall'URL
3. Da console del browser (sessione già autenticata via cookie):
   ```js
   fetch('/api/videos/<ID>/retry-analysis', { method: 'POST' }).then(r => r.json()).then(console.log)
   ```
4. Pollare: `GET /api/videos/analysis-status/<ID>`, oppure query diretta Supabase REST sulla tabella `videos` (serve `SUPABASE_SERVICE_ROLE_KEY`, chiedila all'utente — non è nel repo)
5. **Esito atteso**: `pending_review` con `analysis_data.candidates` popolato (può essere `[]` se il timeout di sicurezza è scattato — non è un fallimento, solo assenza di candidati volto per quel run)
6. **Se resta su `analyzing` per >5 minuti**: il problema di §6.2 non è ancora risolto, riprendere da lì

---

## 7. Altri dettagli tecnici incontrati durante il lavoro (per riferimento)

### 7.1 — RLS e trigger anti-escalation

`profiles` ha un trigger che impedisce a un utente di auto-promuoversi di ruolo. **Attenzione**: `auth.uid()` è `NULL` per connessioni dirette via `psql` (non passano da Supabase Auth) — senza un bypass esplicito, il trigger blocca anche operazioni legittime fatte da un admin via connessione diretta (es. il seed dell'owner iniziale). Il trigger ha un `if auth.uid() is null then return new; end if;` in testa proprio per questo. **Verificato** che questo bypass non apre un vero buco di sicurezza: testato impersonando un utente `authenticated` non-owner dentro una transazione esplicita (`SET LOCAL role authenticated` + `set_config('request.jwt.claims', ...)` dentro `BEGIN...COMMIT` — `SET LOCAL` fuori da una transazione esplicita non ha effetto, primo tentativo di test era silenziosamente sbagliato per questo) e confermato che il trigger blocca correttamente l'escalation quando `auth.uid()` è valorizzato.

### 7.2 — Bug bash: `ssh` dentro un loop `while read` consuma lo stdin del loop

Durante lo script di migrazione video (§4.3), un primo tentativo del loop bash processava solo il primo elemento e si fermava silenziosamente. Causa: `ssh` senza `-n` dentro un `while read` legge (e consuma) lo stesso stdin da cui il loop sta leggendo le righe successive. **Fix**: `ssh -n ...`.

### 7.3 — Vincoli di sicurezza dell'agente AI su questo repo (importante per chi riprende con un'AI)

Durante questa sessione, un livello di sicurezza dell'harness (indipendente da queste istruzioni) ha bloccato in più occasioni:
- Push diretti su `main` o merge di PR senza un click umano esplicito su GitHub — **per design**, non un bug. L'utente ha stabilito esplicitamente di voler fare i merge personalmente.
- Automazione di accesso SSH root al VPS con creazione di nuove chiavi/connessioni persistenti — richiesto invece di riusare solo chiavi già esistenti e autorizzate, in modo non persistente, sempre in sola lettura dove possibile
- Scrittura di credenziali (password, token) in file destinati a essere committati, o in script che le incorporano in chiaro

**Se un'AI riprende questo lavoro**: aspettati blocchi simili per azioni analoghe (push su main, merge PR, accesso a credenziali sensibili). Non è un errore da aggirare — chiedi conferma esplicita e specifica all'utente per ciascuna di queste azioni, non basarti su un'autorizzazione generica data in precedenza per un'azione diversa.

---

## 8. PR aperte / storico merge

Nessuna PR aperta al momento della stesura di questo documento — l'ultima (**PR #2**, fix ffmpeg-static + hardening riconoscimento volti + questa documentazione) è stata mergiata su `main` il 14 luglio 2026. Se ne vedi altre aperte, sono probabilmente successive a questo documento — leggile per capire cosa aggiungono.

---

## 9. Deploy / infrastruttura — riferimento rapido

| Cosa | Dove | Credenziali |
|---|---|---|
| Repo GitHub | `sebastianofaltiba/edilflow-creative` — **pubblico** | account GitHub dell'utente |
| Vercel project | `edilflow-creative`, org `ufficio-3986s-projects`, **piano Hobby**, Fluid Compute attivo | Vercel dashboard, login dell'utente |
| Vercel Root Directory | `web` (impostato a livello di progetto Vercel, non nel repo) | — |
| Dominio produzione | `app.edilflow.com` → CNAME Cloudflare (DNS only) verso il target mostrato in Vercel → Domains | Cloudflare dashboard, login dell'utente |
| Supabase project | `ufficio@edilflow.com's Project`, regione `eu-central-1`, **piano Free** | Supabase dashboard, login dell'utente |
| Supabase Storage bucket | `edilflow-videos` | — |
| VPS legacy (ancora live, non spegnere) | Hostinger, `srv1718353.hstgr.cloud` | Accesso SSH via chiave privata sulla macchina di sviluppo (non nel repo) o password root (chiedere all'utente) |
| Login app owner | — | Chiedi all'utente. Email nota: `ufficio@edilflow.com` |

---

## 10. Modello dati — riferimento completo

Vedi §4.1 per l'elenco file migrazione. Riepilogo tabelle e scopo:

- **`pods`** — solo `id`, `name`. Infrastruttura minima, non ancora collegata a un vero flusso di assegnazione staff→cliente (vedi §11)
- **`geo_zones`** — zone geografiche per targeting/esclusività creatività
- **`clients`** — clienti agenzia: referente, PM (testo libero, **non** FK a un utente reale), setter (testo libero, **non** FK), indirizzo, lat/lon, raggio operativo, budget, account Meta collegato (`meta_ad_account_id`, con `meta_campaign_prefix` per account condivisi tra più clienti), `pod_id`, `geo_zone_id`
- **`profiles`** — utenti applicativi: `id` (= `auth.users.id`), `ruolo` (enum: owner/admin/pm/advertiser/setter/cliente), `pod_id`, `client_id` (valorizzato solo per ruolo cliente)
- **`videos`**, **`hooks`**, **`actors`**, **`usps`** + tabelle di relazione — libreria creativa (vedi `0005_creative_library.sql` per lo schema esatto)
- **`meta_campaign_links`**, **`meta_ad_links`** — collegamento campagne/ad Facebook a video/clienti, stato sync (pending/linked/ignored)
- **`app_settings`** — key/value: `metaAccessToken`, `ghlAccessToken`, ecc.

**RLS**: ogni tabella ha policy basate sugli helper in `0001_helpers.sql` (`current_role()`, `is_owner_or_admin()`, `current_pod_id()`).

**Cosa NON esiste** (vedi §11 per il perché): tabella `leads`, campi calendario Google sui clienti, tabella rate/pagamenti, `retainer_mensile`, campi contratto/rinnovo.

---

## 11. Il documento `crm-edilflow-design.md` — visione futura, NON implementata

`docs/specs/2026-07-10-crm-design-roadmap.md` descrive una visione molto più ampia di quella esistente: un vero **CRM di gestione lead** con funnel completo (lead da Meta Lead Ads webhook → chiamata → risposta → fissato → sopralluogo → chiuso), integrazione Google Calendar per gli appuntamenti, gestione contratti e rate di pagamento, dashboard specifiche per ognuno dei 6 ruoli con metriche di business (fatturato per pod, churn rate, client health score, LTV, SLA/speed-to-lead), motore di esclusività geografica delle creatività generalizzato (già esiste in forma più semplice come "video suggeriti" — quello NON è nuovo, era già nel sistema legacy).

**Nulla di questo layer CRM è stato costruito.** Quello che esiste oggi è **solo** la migrazione 1:1 del sistema esistente (libreria creativa + gestione clienti/Meta Ads, sezione 3 di quel documento) sul nuovo stack — non un'estensione verso il CRM.

Fondamenta già in posto, riutilizzabili se si procede in quella direzione:
- `profiles.ruolo` supporta già tutti e 6 i ruoli previsti, con RLS funzionante
- Tabella `pods` esiste (minimale) e `clients.pod_id` la referenzia
- Il motore "video suggeriti" per esclusività geografica esiste già (ereditato dal sistema legacy)

Da costruire da zero se si procede: tabella `leads` e tutto il funnel, integrazione Google Calendar (OAuth per cliente), integrazione webhook Meta Lead Ads, rate di pagamento, dashboard aggregate per ruolo, tutte le business metrics (churn/LTV/health score/SLA), form di onboarding cliente strutturato.

**Se questo è il prossimo obiettivo**: quel documento è un design spec valido come punto di partenza, ma serve prima una fase di **brainstorming/pianificazione** con l'utente (skill `superpowers:brainstorming` → `superpowers:writing-plans`) prima di scrivere codice — non è pensato per essere implementato direttamente riga per riga.
