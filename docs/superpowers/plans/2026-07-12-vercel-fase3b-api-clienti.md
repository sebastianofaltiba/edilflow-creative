# Vercel/Supabase Migrazione — Fase 3b: API Backend (Clienti) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Portare `backend/src/routes/clienti.ts` (477 righe: CRUD clienti, geocoding Nominatim, suggerimento video con calcolo geo-overlap e CPL via Meta Graph API) a Next.js Route Handlers su Supabase.

**Architecture:** Stesso pattern di Fase 3a (`requireAuth()`/`requireRole()` da `@/lib/api-auth`). La mappatura camelCase (Prisma/API contract) ↔ snake_case (colonne Supabase) viene isolata in un modulo dedicato `web/src/lib/clienti-helpers.ts` (funzioni `serializeClient`, `geocodeAddress`, `geocodeZoneOperative`), così i Route Handler restano leggibili. Il contratto JSON esposto al frontend resta identico a quello Express (stessi nomi di campo in camelCase), per non rompere compatibilità con la SPA esistente durante la transizione.

**Tech Stack:** Next.js Route Handlers, `@supabase/ssr`, TypeScript, Nominatim (OpenStreetMap) per geocoding, Meta Graph API per CPL

---

## Task 1: Helper condivisi (geocoding + serializzazione)

**Files:**
- Create: `web/src/lib/clienti-helpers.ts`

- [ ] **Step 1: Scrivere l'helper**

```typescript
/**
 * Geocoding via Nominatim (OpenStreetMap, gratuito, no API key).
 * Best-effort: in caso di errore o no risultati, non blocca il salvataggio del cliente.
 * Limite di cortesia Nominatim: max 1 req/sec, serve User-Agent identificativo.
 */
export async function geocodeAddress(address: string): Promise<{ lat: number; lon: number } | null> {
  if (!address || !address.trim()) return null;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=it&q=${encodeURIComponent(address.trim())}`;
    const resp = await fetch(url, { headers: { "User-Agent": "EdilFlow/1.0" } });
    if (!resp.ok) return null;
    const data: any = await resp.json();
    if (!Array.isArray(data) || data.length === 0) return null;
    const lat = parseFloat(data[0].lat);
    const lon = parseFloat(data[0].lon);
    if (Number.isNaN(lat) || Number.isNaN(lon)) return null;
    return { lat, lon };
  } catch (e) {
    console.warn("Geocoding fallito:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function geocodeZoneOperative(zones: any): Promise<string | null> {
  const arr = typeof zones === "string" ? JSON.parse(zones) : zones;
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const result = [];
  for (const z of arr) {
    if (z.tipo === "raggio" && z.indirizzo && (z.lat == null || z.lon == null)) {
      const geo = await geocodeAddress(z.indirizzo);
      result.push({ ...z, lat: geo?.lat ?? null, lon: geo?.lon ?? null });
    } else if ((z.tipo === "provincia" || z.tipo === "citta") && z.nome && (z.lat == null || z.lon == null)) {
      const geo = await geocodeAddress(z.nome);
      result.push({ ...z, lat: geo?.lat ?? null, lon: geo?.lon ?? null });
    } else {
      result.push(z);
    }
  }
  return JSON.stringify(result);
}

/**
 * Converte una riga "clients" (snake_case, Supabase) nel contratto JSON
 * camelCase esposto al frontend (stesso shape della vecchia API Express).
 */
export function serializeClient(c: any, pendingCount?: number) {
  return {
    id: c.id,
    nome: c.name,
    referente: c.referente,
    projectManager: c.project_manager,
    indirizzo: c.indirizzo,
    raggioKm: c.raggio_km,
    budgetGiornaliero: c.budget_giornaliero,
    setter: c.setter,
    obiettivoAppuntamenti: c.obiettivo_appuntamenti,
    orariAppuntamenti: c.orari_appuntamenti,
    durataAppuntamenti: c.durata_appuntamenti,
    distanzaAppuntamenti: c.distanza_appuntamenti,
    zoneOperative: c.zone_operative ? JSON.parse(c.zone_operative) : null,
    latitude: c.latitude,
    longitude: c.longitude,
    metaAdAccountId: c.meta_ad_account_id,
    metaAdAccountName: c.meta_ad_account_name,
    metaCampaignPrefix: c.meta_campaign_prefix,
    attivo: c.attivo ?? true,
    usps: Array.isArray(c.usps) ? c.usps.map((u: any) => ({ id: u.id, label: u.label })) : [],
    pendingCampaignsCount: pendingCount,
    createdAt: c.created_at,
  };
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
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
git add web/src/lib/clienti-helpers.ts
git commit -m "feat(web): add clienti geocoding and serialization helpers"
```

---

## Task 2: `GET/POST /api/clienti`

**Files:**
- Create: `web/src/app/api/clienti/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { geocodeAddress, geocodeZoneOperative, serializeClient } from "@/lib/clienti-helpers";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase
    .from("clients")
    .select("*, usps(id, label), meta_campaign_links(status, fb_campaign_name)")
    .order("name");

  if (error) {
    console.error("Get clienti error:", error);
    return NextResponse.json({ error: "Errore nel recupero clienti" }, { status: 500 });
  }

  const result = (data || []).map((c: any) => {
    const pendingLinks = (c.meta_campaign_links || []).filter((l: any) => l.status === "pending");
    const prefix = c.meta_campaign_prefix;
    const pendingCount = prefix
      ? pendingLinks.filter((l: any) => l.fb_campaign_name.includes(prefix)).length
      : pendingLinks.length;
    return serializeClient(c, pendingCount);
  });

  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const body = await req.json();
  const {
    nome, referente, projectManager, indirizzo, raggioKm, budgetGiornaliero,
    setter, obiettivoAppuntamenti, orariAppuntamenti, durataAppuntamenti,
    distanzaAppuntamenti, zoneOperative,
  } = body;

  if (!nome || typeof nome !== "string" || !nome.trim()) {
    return NextResponse.json({ error: "Il campo nome è obbligatorio" }, { status: 400 });
  }

  const indir = indirizzo?.trim() || null;
  const geo = indir ? await geocodeAddress(indir) : null;
  const geocodedZone = zoneOperative ? await geocodeZoneOperative(zoneOperative) : null;

  const { data, error } = await supabase
    .from("clients")
    .insert({
      name: nome.trim(),
      referente: referente?.trim() || null,
      project_manager: projectManager?.trim() || null,
      indirizzo: indir,
      raggio_km: raggioKm != null ? Number(raggioKm) : 30,
      budget_giornaliero: budgetGiornaliero != null ? Number(budgetGiornaliero) : null,
      setter: setter?.trim() || null,
      obiettivo_appuntamenti: obiettivoAppuntamenti != null ? Number(obiettivoAppuntamenti) : null,
      orari_appuntamenti: orariAppuntamenti?.trim() || null,
      durata_appuntamenti: durataAppuntamenti?.trim() || null,
      distanza_appuntamenti: distanzaAppuntamenti?.trim() || null,
      zone_operative: geocodedZone,
      latitude: geo?.lat ?? null,
      longitude: geo?.lon ?? null,
    })
    .select()
    .single();

  if (error) {
    console.error("Create cliente error:", error);
    return NextResponse.json({ error: "Errore nella creazione del cliente" }, { status: 500 });
  }

  return NextResponse.json(serializeClient(data), { status: 201 });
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
git add web/src/app/api/clienti/route.ts
git commit -m "feat(web): port GET/POST /api/clienti to Next.js route handler"
```

---

## Task 3: `GET /api/clienti/geocode-suggest`

**Files:**
- Create: `web/src/app/api/clienti/geocode-suggest/route.ts`

Nota: endpoint pubblico anche nella versione Express originale (nessun controllo ruolo, solo autenticazione). Va chiamato con debounce (>= 300ms) lato frontend per rispettare il rate limit Nominatim (1 req/sec).

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function GET(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  if (q.length < 3) return NextResponse.json([]);

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&countrycodes=it&q=${encodeURIComponent(q)}`;
    const resp = await fetch(url, { headers: { "User-Agent": "EdilFlow/1.0" } });
    if (!resp.ok) return NextResponse.json([]);
    const data: any = await resp.json();
    const items = Array.isArray(data)
      ? data
          .map((d: any) => ({ displayName: d.display_name, lat: parseFloat(d.lat), lon: parseFloat(d.lon), type: d.type }))
          .filter((d: any) => !Number.isNaN(d.lat) && !Number.isNaN(d.lon))
      : [];
    return NextResponse.json(items);
  } catch (e) {
    console.warn("Geocode-suggest failed:", e instanceof Error ? e.message : e);
    return NextResponse.json([]);
  }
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
git add web/src/app/api/clienti/geocode-suggest/route.ts
git commit -m "feat(web): port GET /api/clienti/geocode-suggest to Next.js route handler"
```

---

## Task 4: `PUT/DELETE /api/clienti/:id`

**Files:**
- Create: `web/src/app/api/clienti/[id]/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { geocodeAddress, geocodeZoneOperative, serializeClient } from "@/lib/clienti-helpers";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const {
    nome, referente, projectManager, indirizzo, raggioKm, budgetGiornaliero,
    metaAdAccountId, metaAdAccountName, metaCampaignPrefix, latitude, longitude,
    uspIds, setter, obiettivoAppuntamenti, orariAppuntamenti, durataAppuntamenti,
    distanzaAppuntamenti, zoneOperative, attivo,
  } = body;

  const { data: existing, error: findError } = await supabase.from("clients").select("*").eq("id", id).single();
  if (findError || !existing) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }

  const newIndirizzo = indirizzo !== undefined ? (indirizzo?.trim() || null) : existing.indirizzo;
  const indirizzoChanged = indirizzo !== undefined && newIndirizzo !== existing.indirizzo;
  let lat = existing.latitude;
  let lon = existing.longitude;
  if (latitude !== undefined && longitude !== undefined) {
    lat = latitude == null ? null : Number(latitude);
    lon = longitude == null ? null : Number(longitude);
  } else if (indirizzoChanged) {
    if (newIndirizzo) {
      const geo = await geocodeAddress(newIndirizzo);
      lat = geo?.lat ?? null;
      lon = geo?.lon ?? null;
    } else {
      lat = null;
      lon = null;
    }
  }

  const update: any = {
    name: nome?.trim() || existing.name,
    referente: referente !== undefined ? (referente?.trim() || null) : existing.referente,
    project_manager: projectManager !== undefined ? (projectManager?.trim() || null) : existing.project_manager,
    indirizzo: newIndirizzo,
    raggio_km: raggioKm !== undefined ? (raggioKm == null ? null : Number(raggioKm)) : existing.raggio_km,
    budget_giornaliero: budgetGiornaliero !== undefined ? (budgetGiornaliero == null ? null : Number(budgetGiornaliero)) : existing.budget_giornaliero,
    latitude: lat,
    longitude: lon,
    setter: setter !== undefined ? (setter?.trim() || null) : existing.setter,
    obiettivo_appuntamenti: obiettivoAppuntamenti !== undefined ? (obiettivoAppuntamenti == null ? null : Number(obiettivoAppuntamenti)) : existing.obiettivo_appuntamenti,
    orari_appuntamenti: orariAppuntamenti !== undefined ? (orariAppuntamenti?.trim() || null) : existing.orari_appuntamenti,
    durata_appuntamenti: durataAppuntamenti !== undefined ? (durataAppuntamenti?.trim() || null) : existing.durata_appuntamenti,
    distanza_appuntamenti: distanzaAppuntamenti !== undefined ? (distanzaAppuntamenti?.trim() || null) : existing.distanza_appuntamenti,
    zone_operative: zoneOperative !== undefined ? (zoneOperative ? await geocodeZoneOperative(zoneOperative) : null) : existing.zone_operative,
    meta_ad_account_id: metaAdAccountId !== undefined ? (metaAdAccountId || null) : existing.meta_ad_account_id,
    meta_ad_account_name: metaAdAccountName !== undefined ? (metaAdAccountName || null) : existing.meta_ad_account_name,
    meta_campaign_prefix: metaCampaignPrefix !== undefined ? (metaCampaignPrefix?.trim() || null) : existing.meta_campaign_prefix,
    attivo: attivo !== undefined ? Boolean(attivo) : existing.attivo,
  };

  const { data, error } = await supabase.from("clients").update(update).eq("id", id).select().single();
  if (error) {
    console.error("Update cliente error:", error);
    return NextResponse.json({ error: "Errore nell'aggiornamento del cliente" }, { status: 500 });
  }

  // Multi-select USP: sostituisce completamente le relazioni esistenti (client_usps)
  if (Array.isArray(uspIds)) {
    await supabase.from("client_usps").delete().eq("client_id", id);
    if (uspIds.length > 0) {
      await supabase.from("client_usps").insert(uspIds.map((uspId: string) => ({ client_id: id, usp_id: uspId })));
    }
  }

  const { data: usps } = await supabase.from("usps").select("id, label").in(
    "id",
    (await supabase.from("client_usps").select("usp_id").eq("client_id", id)).data?.map((r: any) => r.usp_id) || []
  );

  return NextResponse.json(serializeClient({ ...data, usps: usps || [] }));
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("clients").select("id").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }

  const { error } = await supabase.from("clients").delete().eq("id", id);
  if (error) {
    console.error("Delete cliente error:", error);
    return NextResponse.json({ error: "Errore nell'eliminazione del cliente" }, { status: 500 });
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
git add "web/src/app/api/clienti/[id]/route.ts"
git commit -m "feat(web): port PUT/DELETE /api/clienti/:id to Next.js route handler"
```

---

## Task 5: `POST /api/clienti/:id/geocode`

**Files:**
- Create: `web/src/app/api/clienti/[id]/geocode/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { geocodeAddress, serializeClient } from "@/lib/clienti-helpers";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("clients").select("*").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }
  if (!existing.indirizzo) {
    return NextResponse.json({ error: "Cliente senza indirizzo" }, { status: 400 });
  }

  const geo = await geocodeAddress(existing.indirizzo);
  if (!geo) {
    return NextResponse.json({ error: "Indirizzo non geolocalizzabile" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("clients")
    .update({ latitude: geo.lat, longitude: geo.lon })
    .eq("id", id)
    .select()
    .single();

  if (error) {
    console.error("Geocode cliente error:", error);
    return NextResponse.json({ error: "Errore nel geocoding" }, { status: 500 });
  }

  return NextResponse.json(serializeClient(data));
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
git add "web/src/app/api/clienti/[id]/geocode/route.ts"
git commit -m "feat(web): port POST /api/clienti/:id/geocode to Next.js route handler"
```

---

## Task 6: `GET /api/clienti/:id/video-suggestions`

**Files:**
- Create: `web/src/app/api/clienti/[id]/video-suggestions/route.ts`

Nota: porting fedele della logica Express, inclusi i commenti originali sulle scelte di business logic (media dei CPL per cliente, non CPL globale, per non favorire chi spende molto).

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { haversineKm } from "@/lib/clienti-helpers";

interface VideoSuggestion {
  id: string;
  name: string;
  usp: string | null;
  actors: string[];
  neverUsed: boolean;
  usedBy: { id: string; name: string }[];
  cpl: number | null;
  spend: number;
  leads: number;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const limit = Math.max(1, Math.min(20, parseInt(req.nextUrl.searchParams.get("limit") || "5", 10) || 5));
  const ignoraRaggio = req.nextUrl.searchParams.get("ignoraRaggio") === "1";
  const ignoraUsp = req.nextUrl.searchParams.get("ignoraUsp") === "1";
  const escludiAttore = req.nextUrl.searchParams.get("escludiAttore") === "1";
  const includiGiaUsati = req.nextUrl.searchParams.get("includiGiaUsati") === "1";

  const { data: client } = await supabase
    .from("clients")
    .select("*, client_usps(usp_id)")
    .eq("id", id)
    .single();

  if (!client) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }

  const clientUspIds = (client.client_usps || []).map((r: any) => r.usp_id);
  if (!ignoraUsp && clientUspIds.length === 0) {
    return NextResponse.json({ suggestions: [], reason: "Il cliente non ha USP applicabili. Aggiungi USP nella scheda." });
  }

  let videoQuery = supabase
    .from("videos")
    .select(`
      id, name, storage_url,
      video_usps(usp_id, usps(id, label)),
      video_actors(actor_id, actors(id, name)),
      meta_campaign_links(client_id, fb_active, status, clients(id, name, latitude, longitude, raggio_km))
    `)
    .eq("status", "completed");

  const { data: candidateVideos, error: videosError } = await videoQuery;
  if (videosError) {
    console.error("video-suggestions query error:", videosError);
    return NextResponse.json({ error: "Errore nel calcolo dei video suggeriti" }, { status: 500 });
  }

  let videos = candidateVideos || [];
  if (!ignoraUsp) {
    videos = videos.filter((v: any) => (v.video_usps || []).some((vu: any) => clientUspIds.includes(vu.usp_id)));
  }

  const myLat = client.latitude;
  const myLon = client.longitude;
  const myRad = client.raggio_km ?? 30;

  const conflictingActorIds = new Set<string>();
  if (escludiAttore && myLat != null && myLon != null) {
    for (const v of videos) {
      for (const l of v.meta_campaign_links || []) {
        if (l.client_id === id || !l.fb_active || l.status !== "linked") continue;
        const oc = l.clients as any;
        if (!oc || oc.latitude == null || oc.longitude == null) continue;
        const dist = haversineKm(myLat, myLon, oc.latitude, oc.longitude);
        if (dist <= myRad + (oc.raggio_km ?? 30)) {
          for (const a of v.video_actors || []) conflictingActorIds.add(a.actor_id);
        }
      }
    }
  }

  const eligible: VideoSuggestion[] = [];

  for (const v of videos) {
    const allLinks = (v.meta_campaign_links || []).filter((l: any) => l.status === "linked");
    const allOtherUsages = allLinks.filter((l: any) => l.client_id !== id);
    const activeOtherUsages = allOtherUsages.filter((l: any) => l.fb_active);
    const usedByCurrent = allLinks.some((l: any) => l.client_id === id);
    if (usedByCurrent && !includiGiaUsati) continue;

    if (escludiAttore && conflictingActorIds.size > 0) {
      const hasConflictingActor = (v.video_actors || []).some((a: any) => conflictingActorIds.has(a.actor_id));
      if (hasConflictingActor) continue;
    }

    if (!ignoraRaggio && activeOtherUsages.length > 0) {
      if (myLat == null || myLon == null) continue;
      let conflict = false;
      for (const u of activeOtherUsages) {
        const oc = u.clients as any;
        if (!oc || oc.latitude == null || oc.longitude == null) continue;
        const dist = haversineKm(myLat, myLon, oc.latitude, oc.longitude);
        const minDistForNoOverlap = myRad + (oc.raggio_km ?? 30);
        if (dist <= minDistForNoOverlap) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;
    }

    const usedByMap = new Map<string, { id: string; name: string }>();
    for (const u of allOtherUsages) {
      const uc = u.clients as any;
      if (uc) usedByMap.set(u.client_id, { id: u.client_id, name: uc.name });
    }

    eligible.push({
      id: v.id,
      name: v.name,
      usp: (v.video_usps || []).map((vu: any) => vu.usps?.label).filter(Boolean).join(", ") || null,
      actors: (v.video_actors || []).map((a: any) => a.actors?.name).filter(Boolean),
      neverUsed: allOtherUsages.length === 0,
      usedBy: Array.from(usedByMap.values()),
      cpl: null,
      spend: 0,
      leads: 0,
    });
  }

  // CPL medio per video: media dei CPL dei clienti che lo usano (non CPL globale,
  // per non favorire chi spende molto). Best-effort: se il token Meta manca, cpl resta null.
  const { data: tokenRow } = await supabase.from("app_settings").select("value").eq("key", "metaAccessToken").maybeSingle();
  const token = tokenRow?.value || process.env.META_ACCESS_TOKEN || null;

  if (token) {
    const otherClientIds = Array.from(new Set(eligible.flatMap((v) => v.usedBy.map((u) => u.id))));
    if (otherClientIds.length > 0) {
      const { data: otherClients } = await supabase
        .from("clients")
        .select("id, meta_ad_account_id, meta_campaign_links(fb_campaign_id, video_id, status)")
        .in("id", otherClientIds);

      const usageByVideo = new Map<string, { _cid: string; spend: number; leads: number }[]>();

      for (const oc of otherClients || []) {
        if (!oc.meta_ad_account_id) continue;
        const fields = "campaign_id,spend,actions";
        const url = `https://graph.facebook.com/v25.0/${oc.meta_ad_account_id}/insights?level=campaign&fields=${encodeURIComponent(fields)}&date_preset=maximum&limit=200&access_token=${encodeURIComponent(token)}`;
        try {
          const r = await fetch(url);
          const j: any = await r.json();
          if (!r.ok || j.error) continue;

          const linkByCampId = new Map<string, string>();
          for (const l of oc.meta_campaign_links || []) {
            if (l.status === "linked" && l.video_id) linkByCampId.set(l.fb_campaign_id, l.video_id);
          }

          for (const row of (j.data || []) as any[]) {
            const vid = linkByCampId.get(String(row.campaign_id));
            if (!vid) continue;
            const leadAction = Array.isArray(row.actions) ? row.actions.find((a: any) => a.action_type === "lead") : null;
            const spend = row.spend ? Number(row.spend) : 0;
            const leads = leadAction ? Number(leadAction.value) : 0;
            const list = usageByVideo.get(vid) || [];
            const lastForThisClient = list.find((x) => x._cid === oc.id);
            if (lastForThisClient) {
              lastForThisClient.spend += spend;
              lastForThisClient.leads += leads;
            } else {
              list.push({ _cid: oc.id, spend, leads });
            }
            usageByVideo.set(vid, list);
          }
        } catch {
          /* skip */
        }
      }

      for (const v of eligible) {
        const usages = usageByVideo.get(v.id) || [];
        const cpls = usages.map((u) => (u.leads > 0 ? u.spend / u.leads : null)).filter((x): x is number => x !== null);
        if (cpls.length > 0) {
          v.cpl = cpls.reduce((a, b) => a + b, 0) / cpls.length;
          v.spend = usages.reduce((s, u) => s + u.spend, 0);
          v.leads = usages.reduce((s, u) => s + u.leads, 0);
        }
      }
    }
  }

  eligible.sort((a, b) => {
    if (a.cpl == null && b.cpl == null) return a.name.localeCompare(b.name, "it");
    if (a.cpl == null) return 1;
    if (b.cpl == null) return -1;
    return a.cpl - b.cpl;
  });

  return NextResponse.json({ suggestions: eligible.slice(0, limit), totalEligible: eligible.length });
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
git add "web/src/app/api/clienti/[id]/video-suggestions/route.ts"
git commit -m "feat(web): port GET /api/clienti/:id/video-suggestions to Next.js route handler"
```

---

## Task 7: Verifica finale

**Files:**
- Nessuno (solo verifica)

- [ ] **Step 1: Build di produzione**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run build 2>&1 | tail -30
```

Expected: build completata senza errori, tutte le route `/api/clienti/*` elencate nell'output.

- [ ] **Step 2: Verificare che tutte le route risultino registrate**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run build 2>&1 | grep "api/clienti"
```

Expected: 5 route elencate (`/api/clienti`, `/api/clienti/geocode-suggest`, `/api/clienti/[id]`, `/api/clienti/[id]/geocode`, `/api/clienti/[id]/video-suggestions`).

## Verification Checklist

- [ ] `npx tsc --noEmit` pulito in `web/`
- [ ] `npm run build` completa senza errori
- [ ] Tutte le 5 route `/api/clienti/*` registrate nel build output
- [ ] Nessuna modifica a `backend/`, `frontend/`, `docker-compose.yml`
