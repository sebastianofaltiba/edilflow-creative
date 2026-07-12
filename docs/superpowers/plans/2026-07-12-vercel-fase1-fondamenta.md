# Vercel/Supabase Migrazione — Fase 1: Fondamenta — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scaffoldare un progetto Next.js (App Router, TypeScript) in `web/` dentro il repo esistente, con client Supabase configurato a livello di scheletro, pronto per essere collegato a Vercel non appena l'utente ha completato la creazione degli account.

**Architecture:** Nuova cartella `web/` che convive con `backend/` e `frontend/` esistenti (nessuna modifica a quelli). Next.js App Router perché è lo standard corrente per Vercel. Client Supabase diviso in due moduli (`lib/supabase/client.ts` per browser, `lib/supabase/server.ts` per server components/route handlers) secondo il pattern ufficiale `@supabase/ssr`.

**Tech Stack:** Next.js 15+ (App Router), TypeScript, Tailwind CSS, `@supabase/supabase-js`, `@supabase/ssr`

---

## Prerequisiti — checklist utente (non delegabile, eseguire in parallelo ai task sotto)

Questi passi richiedono le credenziali/il pagamento dell'utente e non bloccano l'esecuzione dei task di codice qui sotto — possono avvenire in parallelo.

- [ ] Creare account su vercel.com, piano **Pro**
- [ ] Creare account su supabase.com, piano Free
- [ ] Su Vercel: "Import Project" → collegare il repo GitHub `sebastianofaltiba/edilflow-creative`, root directory del progetto `web/`
- [ ] Su Supabase: creare un nuovo progetto (regione Europe/Frankfurt), salvare connection string DB, URL progetto, `anon key`, `service_role key`
- [ ] Su Vercel → Project Settings → Domains → aggiungere `crm.edilflow.com`, annotare il record DNS mostrato
- [ ] Su Cloudflare (DNS di `edilflow.com`): creare quel record CNAME per l'host `crm`, proxy **disattivato** ("DNS only")

---

## Task 1: Scaffold del progetto Next.js

**Files:**
- Create: `web/` (intera struttura generata da `create-next-app`)

- [ ] **Step 1: Generare il progetto**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
npx --yes create-next-app@latest web --typescript --tailwind --eslint --app --src-dir --import-alias "@/*" --use-npm --disable-git --yes
```

Expected: la cartella `web/` viene creata con la struttura standard Next.js (`app/`, `public/`, `package.json`, `tsconfig.json`, ecc.), senza un `.git` innestato (grazie a `--disable-git`).

- [ ] **Step 2: Verificare che non sia stato creato un `.git` innestato**

```bash
ls -la web/.git 2>&1
```

Expected: `No such file or directory` (se invece esiste, va rimosso con `rm -rf web/.git` prima di committare, per non creare un submodule accidentale).

- [ ] **Step 3: Verificare che il build funzioni**

```bash
cd web && npm run build 2>&1 | tail -30
```

Expected: build completata senza errori, output tipo "✓ Compiled successfully".

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/
git commit -m "feat: scaffold Next.js app in web/ for Vercel migration"
```

---

## Task 2: Aggiungere le dipendenze Supabase

**Files:**
- Modify: `web/package.json`

- [ ] **Step 1: Installare i pacchetti Supabase**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm install @supabase/supabase-js @supabase/ssr
```

- [ ] **Step 2: Verificare l'installazione**

```bash
node -e "require('@supabase/supabase-js'); require('@supabase/ssr'); console.log('OK')"
```

Expected: `OK`

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/package.json web/package-lock.json
git commit -m "feat: add Supabase client dependencies"
```

---

## Task 3: Client Supabase lato browser

**Files:**
- Create: `web/lib/supabase/client.ts`

- [ ] **Step 1: Creare il client browser**

```typescript
import { createBrowserClient } from "@supabase/ssr";

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

Expected: nessun errore (le variabili d'ambiente non essendo definite in questa fase non causano errori di tipo, solo a runtime se invocate — non le invochiamo ancora in nessuna pagina).

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/lib/supabase/client.ts
git commit -m "feat: add Supabase browser client"
```

---

## Task 4: Client Supabase lato server

**Files:**
- Create: `web/lib/supabase/server.ts`

- [ ] **Step 1: Creare il client server (route handlers, server components)**

```typescript
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

export async function createClient() {
  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll chiamato da un Server Component: ignorabile se c'è
            // middleware che aggiorna la sessione (verrà aggiunto in Fase 2).
          }
        },
      },
    }
  );
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

Expected: nessun errore.

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/lib/supabase/server.ts
git commit -m "feat: add Supabase server client"
```

---

## Task 5: Template variabili d'ambiente

**Files:**
- Create: `web/.env.example`
- Modify: `web/.gitignore` (verifica che `.env*.local` sia già ignorato — di default lo è in un progetto Next.js scaffoldato)

- [ ] **Step 1: Creare il template**

```bash
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
```

Scrivere questo contenuto in `web/.env.example`.

- [ ] **Step 2: Verificare che `.env*.local` sia ignorato da git**

```bash
grep -n "\.env" /Users/sebastiano/Desktop/edilflow-creative/web/.gitignore
```

Expected: una riga tipo `.env*.local` presente (standard nel template Next.js). Se manca, aggiungerla.

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/.env.example
git commit -m "feat: add Supabase env var template"
```

---

## Task 6: vercel.json di base

**Files:**
- Create: `web/vercel.json`

- [ ] **Step 1: Creare un vercel.json minimale**

```json
{
  "framework": "nextjs"
}
```

Nota: resta minimale di proposito. `includeFiles` per i modelli facciali e la config della durata estesa delle function verranno aggiunti in Fase 4 (pipeline video), quando esisteranno le API route che ne hanno bisogno.

- [ ] **Step 2: Verificare che sia JSON valido**

```bash
python3 -c "import json; json.load(open('/Users/sebastiano/Desktop/edilflow-creative/web/vercel.json')); print('OK')"
```

Expected: `OK`

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/vercel.json
git commit -m "feat: add base vercel.json"
```

---

## Task 7: Verifica finale locale

**Files:**
- Nessuno (solo verifica)

- [ ] **Step 1: Avviare il dev server e verificare che risponda**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run dev > /tmp/nextjs-dev.log 2>&1 &
sleep 4
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000
```

Expected: `200`

- [ ] **Step 2: Fermare il dev server**

```bash
pkill -f "next dev" 2>&1 || true
```

- [ ] **Step 3: Build di produzione finale**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run build 2>&1 | tail -20
```

Expected: build completata senza errori.

---

## Cosa succede dopo (non in questo piano)

Non appena l'utente completa la checklist prerequisiti (account Vercel/Supabase, import del progetto, dominio), Vercel farà il primo deploy automatico al push su GitHub. A quel punto:
- Verificare che `crm.edilflow.com` risolva e mostri la home page di default di Next.js
- Verificare il certificato SSL valido
- Passare alla Fase 2 (schema DB & Auth), che richiede le chiavi Supabase create nella checklist prerequisiti

## Verification Checklist

- [ ] `web/` esiste con struttura Next.js standard, nessun `.git` innestato
- [ ] `npm run build` in `web/` completa senza errori
- [ ] `npx tsc --noEmit` in `web/` non produce errori
- [ ] `web/lib/supabase/client.ts` e `web/lib/supabase/server.ts` esistono e compilano
- [ ] `web/.env.example` esiste con le 3 variabili Supabase
- [ ] `web/vercel.json` è JSON valido
- [ ] Dev server risponde 200 su `localhost:3000`
- [ ] Nessuna modifica a `backend/`, `frontend/`, `docker-compose.yml`
