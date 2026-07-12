# Vercel/Supabase Migrazione — Fase 3a: API Backend (USP, Settings, GHL) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Portare le route Express `usp.ts`, `settings.ts`, `ghl.ts` a Next.js Route Handlers su Supabase, stabilendo il pattern di autenticazione/autorizzazione riusabile per tutte le fasi successive.

**Architecture:** Ogni Route Handler usa il client Supabase server-side (`web/src/lib/supabase/server.ts`, già esistente) per leggere l'utente autenticato dai cookie di sessione. Un helper condiviso (`web/src/lib/api-auth.ts`) centralizza il pattern "utente autenticato + ruolo consentito", restituendo risposte 401/403 coerenti con l'API Express esistente. Le query Supabase rispettano comunque le RLS come ulteriore livello di difesa indipendente dal controllo esplicito nel Route Handler.

**Tech Stack:** Next.js Route Handlers (App Router), `@supabase/ssr`, TypeScript

**Scope:** Solo `usp`, `settings`, `ghl` — le altre route (`actors`, `hooks`, `clienti`, `videos`, `meta`) dipendono da storage file (MinIO→Supabase Storage, Fase 4) o sono troppo estese per questo piano; verranno portate in piani successivi.

---

## Task 1: Helper di autenticazione/autorizzazione condiviso

**Files:**
- Create: `web/src/lib/api-auth.ts`

- [ ] **Step 1: Scrivere l'helper**

```typescript
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export type Profile = {
  id: string;
  email: string;
  nome: string;
  ruolo: string;
  pod_id: string | null;
  client_id: string | null;
  attivo: boolean;
};

export type AuthContext = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  profile: Profile;
};

/**
 * Verifica che ci sia un utente autenticato e attivo, carica il suo profilo.
 * Ritorna { error: NextResponse } se non autenticato (401) — il chiamante
 * deve controllare `if ("error" in result) return result.error;`.
 */
export async function requireAuth(): Promise<AuthContext | { error: NextResponse }> {
  const supabase = await createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();

  if (userError || !user) {
    return { error: NextResponse.json({ error: "Non autenticato" }, { status: 401 }) };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, email, nome, ruolo, pod_id, client_id, attivo")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || !profile.attivo) {
    return { error: NextResponse.json({ error: "Non autenticato" }, { status: 401 }) };
  }

  return { supabase, profile: profile as Profile };
}

/**
 * Verifica che il ruolo dell'utente sia tra quelli consentiti.
 * Va chiamato DOPO requireAuth(). Ritorna null se autorizzato, altrimenti
 * la NextResponse 403 da restituire.
 */
export function requireRole(profile: Profile, allowedRoles: string[]): NextResponse | null {
  if (!allowedRoles.includes(profile.ruolo)) {
    return NextResponse.json({ error: "Permesso negato" }, { status: 403 });
  }
  return null;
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
git add web/src/lib/api-auth.ts
git commit -m "feat(web): add shared auth/role helper for API route handlers"
```

---

## Task 2: `GET/POST /api/usp`

**Files:**
- Create: `web/src/app/api/usp/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase
    .from("usps")
    .select("id, label, description, video_usps(count)")
    .order("label");

  if (error) {
    console.error("Get USPs error:", error);
    return NextResponse.json({ error: "Failed to fetch USPs" }, { status: 500 });
  }

  const usps = (data || []).map((u: any) => ({
    id: u.id,
    label: u.label,
    description: u.description,
    videoCount: u.video_usps?.[0]?.count ?? 0,
  }));

  return NextResponse.json(usps);
}

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const body = await req.json();
  const { label, description } = body;

  if (!label || !description) {
    return NextResponse.json({ error: "label and description are required" }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("usps")
    .insert({ label, description })
    .select("id, label, description")
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ error: "USP label already exists" }, { status: 409 });
    }
    console.error("Create USP error:", error);
    return NextResponse.json({ error: "Failed to create USP" }, { status: 500 });
  }

  return NextResponse.json({ ...data, videoCount: 0 }, { status: 201 });
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/app/api/usp/route.ts
git commit -m "feat(web): port GET/POST /api/usp to Next.js route handler"
```

---

## Task 3: `PUT/DELETE /api/usp/:id`

**Files:**
- Create: `web/src/app/api/usp/[id]/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const { label, description } = body;

  const { data: existing, error: findError } = await supabase
    .from("usps")
    .select("id, label, description")
    .eq("id", id)
    .single();

  if (findError || !existing) {
    return NextResponse.json({ error: "USP not found" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("usps")
    .update({
      label: label || existing.label,
      description: description !== undefined ? description : existing.description,
    })
    .eq("id", id)
    .select("id, label, description")
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ error: "USP label already exists" }, { status: 409 });
    }
    console.error("Update USP error:", error);
    return NextResponse.json({ error: "Failed to update USP" }, { status: 500 });
  }

  return NextResponse.json(data);
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("usps").select("id").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "USP not found" }, { status: 404 });
  }

  const { error } = await supabase.from("usps").delete().eq("id", id);
  if (error) {
    console.error("Delete USP error:", error);
    return NextResponse.json({ error: "Failed to delete USP" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add "web/src/app/api/usp/[id]/route.ts"
git commit -m "feat(web): port PUT/DELETE /api/usp/:id to Next.js route handler"
```

---

## Task 4: `GET/PUT/DELETE /api/settings/meta-token`

**Files:**
- Create: `web/src/app/api/settings/meta-token/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth, requireRole } from "@/lib/api-auth";

async function getSetting(supabase: any, key: string): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin"]);
  if (roleError) return roleError;

  const token = (await getSetting(ctx.supabase, "metaAccessToken")) || process.env.META_ACCESS_TOKEN || null;
  if (!token) {
    return NextResponse.json({ configured: false, last4: null, source: null });
  }

  const fromEnv = !!process.env.META_ACCESS_TOKEN;
  return NextResponse.json({
    configured: true,
    last4: token.slice(-4),
    source: fromEnv && token === process.env.META_ACCESS_TOKEN ? "env" : "db",
  });
}

export async function PUT(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin"]);
  if (roleError) return roleError;

  const body = await req.json();
  const token = String(body?.token || "").trim();
  if (!token) {
    return NextResponse.json({ error: "Token vuoto" }, { status: 400 });
  }
  if (token.length < 20) {
    return NextResponse.json({ error: "Token troppo corto, sembra non valido" }, { status: 400 });
  }

  let fbJson: any;
  try {
    const r = await fetch(`https://graph.facebook.com/v25.0/me?access_token=${encodeURIComponent(token)}`);
    fbJson = await r.json();
    if (!r.ok || fbJson.error) {
      const msg = fbJson?.error?.message || `HTTP ${r.status}`;
      return NextResponse.json({ error: `Token non valido: ${msg}` }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Impossibile validare il token con Facebook" }, { status: 502 });
  }

  const { error } = await ctx.supabase
    .from("app_settings")
    .upsert({ key: "metaAccessToken", value: token, updated_at: new Date().toISOString() });

  if (error) {
    console.error("PUT meta-token error:", error);
    return NextResponse.json({ error: "Errore salvataggio token" }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    configured: true,
    last4: token.slice(-4),
    validatedAs: { id: fbJson.id, name: fbJson.name },
  });
}

export async function DELETE() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin"]);
  if (roleError) return roleError;

  const { error } = await ctx.supabase.from("app_settings").delete().eq("key", "metaAccessToken");
  if (error) {
    console.error("DELETE meta-token error:", error);
    return NextResponse.json({ error: "Errore reset token" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
```

- [ ] **Step 2: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/app/api/settings/meta-token/route.ts
git commit -m "feat(web): port /api/settings/meta-token to Next.js route handler"
```

---

## Task 5: `GET /api/ghl/calendars` e `GET /api/ghl/appointments-count`

**Files:**
- Create: `web/src/app/api/ghl/calendars/route.ts`
- Create: `web/src/app/api/ghl/appointments-count/route.ts`

- [ ] **Step 1: Scrivere `calendars/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_LOCATION_ID = "88a7UKCsfLSwxwfiypHw";

async function getGhlToken(supabase: any): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", "ghlAccessToken").maybeSingle();
  return data?.value ?? null;
}

export async function GET(_req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const token = await getGhlToken(ctx.supabase);
  if (!token) {
    return NextResponse.json({ error: "Token GHL non configurato" }, { status: 500 });
  }

  const r = await fetch(`${GHL_BASE}/calendars/?locationId=${GHL_LOCATION_ID}`, {
    headers: { Accept: "application/json", Version: "v3", Authorization: `Bearer ${token}` },
  });
  if (!r.ok) {
    return NextResponse.json({ error: `GHL API error: ${r.status}` }, { status: r.status });
  }

  const data = (await r.json()) as any;
  const calendars = (data.calendars || [])
    .map((c: any) => ({ id: c.id, name: c.name }))
    .sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));

  return NextResponse.json({ calendars });
}
```

- [ ] **Step 2: Scrivere `appointments-count/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_LOCATION_ID = "88a7UKCsfLSwxwfiypHw";

async function getGhlToken(supabase: any): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", "ghlAccessToken").maybeSingle();
  return data?.value ?? null;
}

export async function GET(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const token = await getGhlToken(ctx.supabase);
  if (!token) {
    return NextResponse.json({ error: "Token GHL non configurato" }, { status: 500 });
  }

  const { searchParams } = new URL(req.url);
  const calendarIds = (searchParams.get("calendarIds") || "").split(",").filter(Boolean);
  const since = searchParams.get("since") || "";
  const until = searchParams.get("until") || "";

  if (!calendarIds.length || !since || !until) {
    return NextResponse.json({ total: 0 });
  }

  const sinceDate = new Date(since + "T00:00:00Z");
  const untilDate = new Date(until + "T23:59:59Z");
  const sinceMs = sinceDate.getTime();
  const farEndMs = new Date(untilDate.getTime() + 180 * 86400000).getTime();

  let total = 0;
  for (const calId of calendarIds) {
    const url = `${GHL_BASE}/calendars/events?locationId=${GHL_LOCATION_ID}&calendarId=${encodeURIComponent(calId)}&startTime=${sinceMs}&endTime=${farEndMs}`;
    const r = await fetch(url, {
      headers: { Accept: "application/json", Version: "2021-04-15", Authorization: `Bearer ${token}` },
    });
    if (!r.ok) continue;
    const data = (await r.json()) as any;
    const events = data.events || [];
    for (const ev of events) {
      if (ev.deleted) continue;
      const added = new Date(ev.dateAdded);
      if (added >= sinceDate && added <= untilDate) total++;
    }
  }

  return NextResponse.json({ total });
}
```

- [ ] **Step 3: Verificare che TypeScript compili**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npx tsc --noEmit
```

- [ ] **Step 4: Commit**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative
git add web/src/app/api/ghl/
git commit -m "feat(web): port GHL calendar routes to Next.js route handlers"
```

---

## Task 6: Verifica end-to-end con sessione reale

**Files:**
- Nessuno (solo verifica)

- [ ] **Step 1: Avviare il dev server Next.js**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run dev > /tmp/nextjs-dev.log 2>&1 &
sleep 4
```

- [ ] **Step 2: Ottenere un cookie di sessione valido per l'owner via password grant**

```bash
curl -s -X POST "https://fopmngcdguavazotfygu.supabase.co/auth/v1/token?grant_type=password" \
  -H "apikey: sb_publishable_KzEAw2ax6_k_hd2mnUueUg_cYhzFu_o" \
  -H "Content-Type: application/json" \
  -d '{"email":"ufficio@edilflow.com","password":"<password owner>"}' > /tmp/auth_response.json
cat /tmp/auth_response.json
```

Expected: risposta JSON con `access_token` e `refresh_token`.

- [ ] **Step 3: Chiamare `/api/usp` senza sessione (deve dare 401) e con sessione (deve dare 200)**

Nota: i Route Handlers Next.js leggono la sessione dai cookie del browser (`@supabase/ssr`), non da un header Bearer diretto — questo step va quindi verificato tramite il Browser pane (login reale sulla pagina, poi chiamata fetch dalla console), non con `curl` puro. Eseguire:

1. Aprire il dev server nel Browser pane
2. Autenticarsi lato client con `supabase.auth.signInWithPassword()` (via `javascript_tool`, non ancora integrato in una UI — chiamata diretta al client Supabase per questo test)
3. Chiamare `fetch('/api/usp')` e verificare status 200 con la lista USP migrata (15 elementi)
4. Senza sessione (tab anonima o dopo logout), verificare che `fetch('/api/usp')` dia 401

- [ ] **Step 4: Fermare il dev server**

```bash
pkill -f "next dev" 2>&1 || true
```

## Verification Checklist

- [ ] `npx tsc --noEmit` pulito in `web/`
- [ ] `npm run build` completa senza errori in `web/`
- [ ] `/api/usp` GET risponde 200 con sessione valida, 401 senza
- [ ] `/api/settings/meta-token` GET risponde 403 per un ruolo diverso da owner/admin
- [ ] `/api/ghl/calendars` risponde con la lista calendari (richiede token GHL configurato in `app_settings`)
