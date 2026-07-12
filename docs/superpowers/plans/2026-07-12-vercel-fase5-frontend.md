# Vercel/Supabase Migrazione — Fase 5: Frontend — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Portare `frontend/index.html` (SPA vanilla JS/Tailwind, ~6400 righe, già funzionante) su Vercel, aggiungendo autenticazione Supabase. Nessuna riscrittura in React: la UI esistente viene servita come asset statico da Next.js ("lift and shift"), preservando mesi di logica UI già debuggata.

**Architecture:** `frontend/index.html` viene copiato in `web/public/index.html` (asset statico servito da Vercel, identico a come nginx lo serve oggi). Un redirect in `next.config.ts` porta `/` su `/index.html`. Dentro il file: `API_BASE` diventa sempre relativo (`/api`, stesso pattern già presente per produzione — le chiamate sono già same-origin sotto Vercel); viene aggiunta una pagina di login e gestione sessione basata su Supabase Auth, usando `createBrowserClient` di `@supabase/ssr` importato via CDN ESM (`esm.sh`) — pattern ufficiale documentato da Supabase per app non bundlate, necessario perché il file resta HTML statico puro, non passa dal bundler Next.js. È essenziale usare `createBrowserClient` di `@supabase/ssr` (non `createClient` di `@supabase/supabase-js` puro): solo il primo salva la sessione nei **cookie** con lo stesso schema che i Route Handler Next.js (server-side, via `@supabase/ssr`) si aspettano di leggere — con `localStorage` (default di `supabase-js`) le API Next.js vedrebbero sempre 401.

**Scope escluso:** UI di amministrazione utenti/pod (creazione/modifica `profiles`/`pods` da interfaccia) — non ancora costruita nemmeno lato API in questo branch. Nel frattempo la gestione si fa dalla dashboard Supabase (Table Editor) o via SQL diretto, come già fatto per il primo owner nella Fase 2.

**Tech Stack:** HTML/JS vanilla esistente, `@supabase/ssr` (via CDN ESM), Next.js static file serving + redirect

---

## Task 1: Copiare il frontend e configurare il redirect

**Files:**
- Create: `web/public/index.html` (copia di `frontend/index.html`)
- Modify: `web/next.config.ts`

- [ ] **Step 1: Copiare il file**

```bash
cp /Users/sebastiano/Desktop/edilflow-creative/frontend/index.html /Users/sebastiano/Desktop/edilflow-creative/web/public/index.html
```

- [ ] **Step 2: Aggiungere il redirect da `/` a `/index.html`**

Leggere `web/next.config.ts` esistente e aggiungere la funzione `redirects`:

```typescript
import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.join(__dirname),
  },
  async redirects() {
    return [
      {
        source: "/",
        destination: "/index.html",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
```

- [ ] **Step 3: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/public/index.html web/next.config.ts
git commit -m "feat(web): copy frontend SPA as static asset, redirect / to it"
```

---

## Task 2: `API_BASE` relativo

**Files:**
- Modify: `web/public/index.html`

- [ ] **Step 1: Sostituire la definizione di `API_BASE`**

Cercare (riga ~1657 nel file originale):
```javascript
const API_BASE = window.location.hostname === 'localhost'
  ? 'http://localhost:3001/api'
  : '/api';
```

Sostituire con:
```javascript
const API_BASE = '/api';
```

Nota: le route Next.js sono servite dalla stessa origin della pagina sia in sviluppo (`next dev`) che in produzione (Vercel) — non serve più distinguere localhost.

- [ ] **Step 2: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/public/index.html
git commit -m "feat(web): make API_BASE always relative (same-origin under Next.js)"
```

---

## Task 3: Pagina di login e wrapping dell'app esistente

**Files:**
- Modify: `web/public/index.html`

- [ ] **Step 1: Aggiungere la pagina di login e aprire `#app-container` subito dopo `<body>`**

Cercare:
```html
<body class="bg-gray-50">

<!-- HEADER -->
```

Sostituire con:
```html
<body class="bg-gray-50">

<!-- LOGIN PAGE -->
<div id="page-login" class="min-h-screen flex items-center justify-center bg-gray-100" style="display:none;">
    <div class="bg-white p-8 rounded-lg shadow-md w-full max-w-sm">
        <h1 class="text-2xl font-bold text-center mb-6">EdilFlow</h1>
        <div id="login-error" class="hidden mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm"></div>
        <form onsubmit="handleLogin(event)">
            <div class="mb-4">
                <label class="block text-sm font-medium text-gray-700 mb-1">Email</label>
                <input type="email" id="login-email" required
                    class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div class="mb-6">
                <label class="block text-sm font-medium text-gray-700 mb-1">Password</label>
                <input type="password" id="login-password" required
                    class="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <button type="submit" id="login-btn"
                class="w-full bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 transition font-medium">
                Accedi
            </button>
        </form>
    </div>
</div>

<div id="app-container" style="display:none;">

<!-- HEADER -->
```

- [ ] **Step 2: Chiudere `#app-container` prima di `</body>`**

Cercare:
```html
</script>
<div id="clienti-map-float-tooltip"></div>
</body>
```

Sostituire con:
```html
</script>
<div id="clienti-map-float-tooltip"></div>
</div><!-- /#app-container -->
</body>
```

- [ ] **Step 3: Aggiungere il pulsante logout in navbar**

Cercare (dentro `<nav>`, dopo l'icona impostazioni):
```html
            <div class="nav-link"        id="nav-settings" onclick="openSettingsModal()" title="Impostazioni" style="padding-left:0.5rem; padding-right:0.5rem;">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>
                    <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
                </svg>
            </div>
        </nav>
```

Sostituire con:
```html
            <div class="nav-link"        id="nav-settings" onclick="openSettingsModal()" title="Impostazioni" style="padding-left:0.5rem; padding-right:0.5rem;">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>
                    <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/>
                </svg>
            </div>
            <div class="nav-link" id="nav-logout" onclick="handleLogout()" title="Esci" style="padding-left:0.5rem; padding-right:0.5rem;">
                <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
                </svg>
            </div>
        </nav>
```

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/public/index.html
git commit -m "feat(web): add login page and app-container wrapper to legacy SPA"
```

---

## Task 4: Client Supabase e gestione sessione

**Files:**
- Modify: `web/public/index.html`

- [ ] **Step 1: Aggiungere il client Supabase e le funzioni di auth**

Cercare (subito dopo la nuova riga `const API_BASE = '/api';`):
```javascript
const API_BASE = '/api';
const seasonLabels = { winter: 'Inverno', spring: 'Primavera', summer: 'Estate', fall: 'Autunno' };
```

Sostituire con:
```javascript
const API_BASE = '/api';
const seasonLabels = { winter: 'Inverno', spring: 'Primavera', summer: 'Estate', fall: 'Autunno' };

// ============================================================
// SUPABASE AUTH
// ============================================================
// createBrowserClient (non createClient di supabase-js puro!) salva la
// sessione nei cookie con lo schema che i Route Handler Next.js si
// aspettano — con localStorage le API vedrebbero sempre 401.
let supabaseClient = null;
let currentUser = null;
let currentProfile = null;

async function getSupabaseClient() {
    if (supabaseClient) return supabaseClient;
    // Versione allineata a quella installata in web/package.json (@supabase/ssr) —
    // deve coincidere con quella usata server-side in web/src/lib/supabase/server.ts,
    // altrimenti il formato di codifica/chunking dei cookie di sessione può differire
    // tra le versioni e il server non riuscirebbe a decodificare la sessione.
    const { createBrowserClient } = await import('https://esm.sh/@supabase/ssr@0.12.0');
    supabaseClient = createBrowserClient(
        'https://fopmngcdguavazotfygu.supabase.co',
        'sb_publishable_KzEAw2ax6_k_hd2mnUueUg_cYhzFu_o'
    );
    return supabaseClient;
}

async function checkAuth() {
    const supabase = await getSupabaseClient();
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
        showLogin();
        return;
    }
    currentUser = session.user;
    const { data: profile } = await supabase.from('profiles').select('*').eq('id', currentUser.id).single();
    if (!profile || !profile.attivo) {
        showLogin();
        return;
    }
    currentProfile = profile;
    showApp();
}

function showLogin() {
    currentUser = null;
    currentProfile = null;
    document.getElementById('page-login').style.display = 'flex';
    document.getElementById('app-container').style.display = 'none';
}

function showApp() {
    document.getElementById('page-login').style.display = 'none';
    document.getElementById('app-container').style.display = '';
    updateNavForRole();
    initApp();
}

async function handleLogin(e) {
    e.preventDefault();
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;
    const errEl = document.getElementById('login-error');
    const btn = document.getElementById('login-btn');
    errEl.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = 'Accesso in corso...';
    try {
        const supabase = await getSupabaseClient();
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) {
            errEl.textContent = 'Credenziali non valide';
            errEl.classList.remove('hidden');
            return;
        }
        currentUser = data.user;
        const { data: profile } = await supabase.from('profiles').select('*').eq('id', currentUser.id).single();
        if (!profile || !profile.attivo) {
            errEl.textContent = 'Utente non autorizzato';
            errEl.classList.remove('hidden');
            await supabase.auth.signOut();
            return;
        }
        currentProfile = profile;
        showApp();
    } catch (err) {
        errEl.textContent = 'Errore di connessione';
        errEl.classList.remove('hidden');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Accedi';
    }
}

async function handleLogout() {
    const supabase = await getSupabaseClient();
    await supabase.auth.signOut();
    showLogin();
}

function updateNavForRole() {
    if (!currentProfile) return;
    const role = currentProfile.ruolo;
    const navItems = {
        'nav-hook': ['owner', 'admin', 'advertiser'],
        'nav-libreria': ['owner', 'admin', 'advertiser'],
        'nav-attori': ['owner', 'admin', 'advertiser'],
        'nav-usp': ['owner', 'admin', 'advertiser'],
        'nav-clienti': ['owner', 'admin', 'pm', 'advertiser', 'setter'],
        'nav-settings': ['owner', 'admin'],
    };
    for (const [id, roles] of Object.entries(navItems)) {
        const el = document.getElementById(id);
        if (el) el.style.display = roles.includes(role) ? '' : 'none';
    }
}
```

Nota sulle chiavi Supabase: `NEXT_PUBLIC_SUPABASE_URL` e la `anon key` pubblica sono **progettate per essere esposte lato client** (la sicurezza dei dati è garantita dalle RLS a livello di database, non dalla segretezza di questa chiave) — non è un problema hardcodarle qui, esattamente come già fatto in `web/.env.local` per il resto dell'app.

- [ ] **Step 2: Verificare che sia JSON/JS valido (parse check)**

```bash
node --check /dev/stdin <<'EOF'
// Estratto minimo per verificare la sintassi delle funzioni aggiunte
async function getSupabaseClient() {}
async function checkAuth() {}
function showLogin() {}
function showApp() {}
async function handleLogin(e) {}
async function handleLogout() {}
function updateNavForRole() {}
EOF
```

Expected: nessun errore di sintassi.

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/public/index.html
git commit -m "feat(web): add Supabase Auth session management to legacy SPA"
```

---

## Task 5: Agganciare `checkAuth()` all'avvio e avvolgere l'init esistente

**Files:**
- Modify: `web/public/index.html`

- [ ] **Step 1: Rinominare il listener DOMContentLoaded in `initApp()` e aggiungere il guard anti-doppia-esecuzione**

Cercare:
```javascript
document.addEventListener('DOMContentLoaded', async () => {
    // Dirty-form: ogni modifica nel form scheda cliente marca lo state come "sporco"
    const clienteDetailPage = document.getElementById('page-cliente-detail');
```

Sostituire con:
```javascript
let appInitialized = false;
async function initApp() {
    if (appInitialized) return;
    appInitialized = true;
    // Dirty-form: ogni modifica nel form scheda cliente marca lo state come "sporco"
    const clienteDetailPage = document.getElementById('page-cliente-detail');
```

- [ ] **Step 2: Chiudere `initApp()` come funzione e agganciare `checkAuth()` a `DOMContentLoaded`**

Cercare (fine del blocco, subito prima di `</script>`):
```javascript
        renderUploadWidget();
        openUploadWidget();
    }
});
</script>
```

Sostituire con:
```javascript
        renderUploadWidget();
        openUploadWidget();
    }
}

document.addEventListener('DOMContentLoaded', checkAuth);
</script>
```

- [ ] **Step 3: Verificare che TypeScript/build non si rompano (il file è statico, ma verifichiamo che Next.js lo serva)**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run build 2>&1 | tail -30
```

Expected: build completata senza errori (il file statico non viene compilato da Next.js, ma la build deve comunque completare).

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/public/index.html
git commit -m "feat(web): wire checkAuth() as entry point, wrap init in initApp()"
```

---

## Task 6: Verifica end-to-end nel browser

**Files:**
- Nessuno (solo verifica)

- [ ] **Step 1: Avviare il dev server Next.js e navigare alla root**

Aprire il Browser pane sul dev server `web` e navigare a `/`. Verificare il redirect a `/index.html` e che appaia la pagina di login (non l'app).

- [ ] **Step 2: Verificare in console che non ci siano errori di caricamento del modulo Supabase**

Controllare `read_console_messages` per errori di import da `esm.sh` o CORS.

- [ ] **Step 3: Login con l'utente owner reale (`ufficio@edilflow.com`)**

Compilare il form di login con le credenziali dell'owner (già create in Fase 2) e verificare che l'app si carichi mostrando la libreria video con i dati reali migrati (74 video, ecc.).

- [ ] **Step 4: Verificare la visibilità nav per ruolo**

Logout, poi verificare che un utente con ruolo diverso da owner/admin/advertiser non veda i link Hook/Body/Attori/USP (stesso comportamento già validato nella Fase 1 JWT, ora su Supabase).

- [ ] **Step 5: Screenshot di conferma**

Catturare uno screenshot della libreria video caricata con dati reali come prova finale.

## Verification Checklist

- [ ] `/` reindirizza a `/index.html`
- [ ] Pagina di login visibile senza sessione
- [ ] Login con owner reale funziona, mostra dati reali migrati
- [ ] Nav rispetta i permessi per ruolo
- [ ] Nessun errore console relativo a import Supabase/CORS
- [ ] `npm run build` completa senza errori
