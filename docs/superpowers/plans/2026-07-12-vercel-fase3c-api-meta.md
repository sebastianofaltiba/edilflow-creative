# Vercel/Supabase Migrazione — Fase 3c: API Backend (Meta Ads) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Portare 9 dei 10 endpoint di `backend/src/routes/meta.ts` (1090 righe: integrazione Facebook Ads — campagne, adset, ads, KPI aggregate) a Next.js Route Handlers su Supabase.

**Architecture:** Stesso pattern delle Fasi 3a/3b (`requireAuth()` da `@/lib/api-auth`). Un modulo condiviso `web/src/lib/meta-helpers.ts` isola: token Meta da `app_settings`, parsing/validazione date range, estrazione statistiche dalla risposta Graph API, cache in-memory per `/advideos` e `/insights` (stesso TTL dell'originale Express — nota: in ambiente serverless la cache in-memory non persiste in modo affidabile tra invocazioni fredde, ma resta un'ottimizzazione innocua entro la stessa istanza calda, non una regressione di correttezza).

**Scope escluso da questo piano:** `POST /api/meta/campaign-link/:fbCampaignId/link-by-fb-video` — scarica il video da Facebook, calcola fingerprint audio/volto (richiede ffmpeg + face-api, non ancora portati) e innesca l'analisi Gemini. Va implementato in Fase 4 insieme alla pipeline video. Il suo endpoint gemello `link-with-video` (link diretto a un Video già esistente in libreria, nessun download/dedup) **è incluso** in questo piano perché non ha quella dipendenza.

**Tech Stack:** Next.js Route Handlers, `@supabase/ssr`, TypeScript, Meta Graph API v25.0

---

## Task 1: Helper condivisi

**Files:**
- Create: `web/src/lib/meta-helpers.ts`

- [ ] **Step 1: Scrivere l'helper**

```typescript
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

export const GRAPH_VERSION = "v25.0";

export async function getMetaToken(supabase: SupabaseClient): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", "metaAccessToken").maybeSingle();
  return data?.value || process.env.META_ACCESS_TOKEN || null;
}

export async function requireMetaToken(supabase: SupabaseClient): Promise<string | NextResponse> {
  const token = await getMetaToken(supabase);
  if (!token) {
    return NextResponse.json(
      { error: "Token Facebook non configurato. Vai in Impostazioni per aggiungerlo." },
      { status: 503 }
    );
  }
  return token;
}

export function fbErrorMessage(json: any, status: number): string {
  return `Facebook: ${json?.error?.message || `Errore Graph API (${status})`}`;
}

export function extractStats(node: any) {
  const stats = node.insights?.data?.[0] || {};
  const leadAction = Array.isArray(stats.actions) ? stats.actions.find((a: any) => a.action_type === "lead") : null;
  return {
    clicks: stats.clicks != null ? Number(stats.clicks) : 0,
    ctr: stats.ctr != null ? Number(stats.ctr) : 0,
    spend: stats.spend != null ? Number(stats.spend) : 0,
    leads: leadAction ? Number(leadAction.value) : 0,
  };
}

export function parseDateRange(req: NextRequest): { since: string; until: string } | NextResponse {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  const since = req.nextUrl.searchParams.get("since") || "";
  const until = req.nextUrl.searchParams.get("until") || "";
  if (!dateRegex.test(since) || !dateRegex.test(until)) {
    return NextResponse.json({ error: "Parametri 'since' e 'until' devono essere YYYY-MM-DD" }, { status: 400 });
  }
  if (since > until) {
    return NextResponse.json({ error: "'since' non può essere successivo a 'until'" }, { status: 400 });
  }
  return { since, until };
}

/**
 * Cache in-memory degli /act_XXX/advideos per ridurre le chiamate Graph.
 * Le URL "source" sono signed con scadenza ~ore: 10 minuti di TTL sono safe.
 * Nota: entro una singola istanza serverless calda; non persiste tra cold start.
 */
const ADVIDEOS_TTL_MS = 10 * 60 * 1000;
export interface AdVideoInfo {
  source?: string | null;
  picture?: string | null;
  permalinkUrl?: string | null;
  title?: string | null;
}
const advideosCache = new Map<string, { fetchedAt: number; byId: Map<string, AdVideoInfo> }>();

export async function getAdvideosMap(adAccountId: string, token: string): Promise<Map<string, AdVideoInfo>> {
  const cached = advideosCache.get(adAccountId);
  if (cached && Date.now() - cached.fetchedAt < ADVIDEOS_TTL_MS) return cached.byId;

  const byId = new Map<string, AdVideoInfo>();
  const fields = "id,source,title,picture,permalink_url";
  let url: string | null = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}/advideos?fields=${encodeURIComponent(fields)}&limit=50&access_token=${encodeURIComponent(token)}`;

  while (url) {
    const res = await fetch(url);
    const json: any = await res.json();
    if (!res.ok || json.error) {
      console.warn("advideos fetch failed:", json?.error?.message || res.status);
      if (byId.size === 0) {
        const empty = new Map<string, AdVideoInfo>();
        advideosCache.set(adAccountId, { fetchedAt: Date.now(), byId: empty });
        return empty;
      }
      break;
    }
    for (const v of (json.data || []) as any[]) {
      byId.set(v.id, {
        source: v.source || null,
        picture: v.picture || null,
        permalinkUrl: v.permalink_url || null,
        title: v.title || null,
      });
    }
    url = json.paging?.next || null;
  }

  advideosCache.set(adAccountId, { fetchedAt: Date.now(), byId });
  return byId;
}

/**
 * Cache insights aggregati per ad account (livello campagna). 5 min TTL.
 */
const INSIGHTS_TTL_MS = 5 * 60 * 1000;
export interface CampaignInsights {
  spend: number;
  clicks: number;
  impressions: number;
  ctr: number;
  leads: number;
}
const insightsCache = new Map<string, { fetchedAt: number; byCampaignId: Map<string, CampaignInsights> }>();

export async function getInsightsForAccount(
  adAccountId: string,
  since: string,
  until: string,
  token: string
): Promise<Map<string, CampaignInsights>> {
  const cacheKey = `${adAccountId}:${since}:${until}`;
  const cached = insightsCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < INSIGHTS_TTL_MS) return cached.byCampaignId;

  const timeRange = JSON.stringify({ since, until });
  const fields = "campaign_id,spend,clicks,impressions,ctr,actions";
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}/insights?level=campaign&fields=${encodeURIComponent(fields)}&time_range=${encodeURIComponent(timeRange)}&limit=200&access_token=${encodeURIComponent(token)}`;

  const result = new Map<string, CampaignInsights>();
  try {
    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      console.warn(`Insights fetch failed for ${adAccountId}:`, json?.error?.message || fbRes.status);
      insightsCache.set(cacheKey, { fetchedAt: Date.now(), byCampaignId: result });
      return result;
    }
    for (const row of (json.data || []) as any[]) {
      const leadAction = Array.isArray(row.actions) ? row.actions.find((a: any) => a.action_type === "lead") : null;
      result.set(String(row.campaign_id), {
        spend: row.spend != null ? Number(row.spend) : 0,
        clicks: row.clicks != null ? Number(row.clicks) : 0,
        impressions: row.impressions != null ? Number(row.impressions) : 0,
        ctr: row.ctr != null ? Number(row.ctr) : 0,
        leads: leadAction != null ? Number(leadAction.value) : 0,
      });
    }
  } catch (e) {
    console.warn(`Insights fetch exception for ${adAccountId}:`, e instanceof Error ? e.message : e);
  }
  insightsCache.set(cacheKey, { fetchedAt: Date.now(), byCampaignId: result });
  return result;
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
git add web/src/lib/meta-helpers.ts
git commit -m "feat(web): add Meta Graph API shared helpers"
```

---

## Task 2: `GET /api/meta/adaccounts`

**Files:**
- Create: `web/src/app/api/meta/adaccounts/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const tokenOrError = await requireMetaToken(ctx.supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  try {
    const fields = "id,name,account_status,business{id,name},currency,timezone_name";
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/me/adaccounts?fields=${encodeURIComponent(fields)}&limit=110&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const accounts: any[] = json.data || [];
    accounts.sort((a, b) => (a.name || "").localeCompare(b.name || "", "it", { sensitivity: "base" }));

    return NextResponse.json(accounts);
  } catch (e) {
    console.error("Meta adaccounts error:", e);
    return NextResponse.json({ error: "Errore nella chiamata a Facebook Graph API" }, { status: 500 });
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
git add web/src/app/api/meta/adaccounts/route.ts
git commit -m "feat(web): port GET /api/meta/adaccounts to Next.js route handler"
```

---

## Task 3: `GET /api/meta/adaccounts/:adAccountId/campaigns`

**Files:**
- Create: `web/src/app/api/meta/adaccounts/[adAccountId]/campaigns/route.ts`

Nota: questo endpoint include la logica di sync silenzioso (crea `MetaCampaignLink` "pending" per campagne nuove, auto-link per nome body corrispondente, aggiorna `fb_active`). Porting fedele 1:1, adattato a query Supabase.

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ adAccountId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { adAccountId } = await params;

  const tokenOrError = await requireMetaToken(supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  if (!/^act_\d+$/.test(adAccountId)) {
    return NextResponse.json({ error: "Ad account ID non valido (atteso formato act_XXXX)" }, { status: 400 });
  }

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  const since = req.nextUrl.searchParams.get("since") || "";
  const until = req.nextUrl.searchParams.get("until") || "";
  if (!dateRegex.test(since) || !dateRegex.test(until)) {
    return NextResponse.json({ error: "Parametri 'since' e 'until' devono essere YYYY-MM-DD" }, { status: 400 });
  }
  if (since > until) {
    return NextResponse.json({ error: "'since' non può essere successivo a 'until'" }, { status: 400 });
  }

  try {
    const timeRange = JSON.stringify({ since, until });
    const fields = `currency,campaigns.limit(100){id,name,status,effective_status,daily_budget,insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const currency: string = json.currency || "EUR";
    const rawCampaigns: any[] = json.campaigns?.data || [];

    const campaigns = rawCampaigns.map((c) => {
      const stats = c.insights?.data?.[0] || {};
      const leadAction = Array.isArray(stats.actions) ? stats.actions.find((a: any) => a.action_type === "lead") : null;
      return {
        id: c.id,
        name: c.name,
        status: c.status,
        effectiveStatus: c.effective_status,
        dailyBudget: c.daily_budget != null ? Number(c.daily_budget) / 100 : null,
        clicks: stats.clicks != null ? Number(stats.clicks) : 0,
        ctr: stats.ctr != null ? Number(stats.ctr) : 0,
        spend: stats.spend != null ? Number(stats.spend) : 0,
        leads: leadAction ? Number(leadAction.value) : 0,
      } as any;
    });

    campaigns.sort((a, b) => {
      const aActive = a.status === "ACTIVE" ? 0 : 1;
      const bActive = b.status === "ACTIVE" ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return (a.name || "").localeCompare(b.name || "", "it", { sensitivity: "base" });
    });

    // SYNC silenzioso MetaCampaignLink
    const { data: clients } = await supabase.from("clients").select("*").eq("meta_ad_account_id", adAccountId);

    for (const client of clients || []) {
      const prefix = client.meta_campaign_prefix;
      const clientCampaigns = prefix ? campaigns.filter((c) => c.name?.includes(prefix)) : campaigns;
      const fbCampaignIds = clientCampaigns.map((c) => c.id);

      const { data: existingLinks } = await supabase
        .from("meta_campaign_links")
        .select("fb_campaign_id, status, video_id, principal_fb_ad_id, videos(name)")
        .in("fb_campaign_id", fbCampaignIds.length ? fbCampaignIds : ["__none__"]);

      const existingByCampaignId = new Map((existingLinks || []).map((l: any) => [l.fb_campaign_id, l]));
      const newCampaigns = clientCampaigns.filter((c) => !existingByCampaignId.has(c.id) && /edilflow/i.test(c.name || ""));

      const { data: clientVideoLinks } = await supabase
        .from("meta_campaign_links")
        .select("videos(id, name)")
        .eq("client_id", client.id)
        .eq("status", "linked")
        .not("video_id", "is", null);

      const videoByBody = new Map<string, string>();
      for (const link of clientVideoLinks || []) {
        const v = (link as any).videos;
        if (v) videoByBody.set(v.name.trim().toLowerCase(), v.id);
      }

      for (const c of newCampaigns) {
        const parts = (c.name || "").split("|").map((s: string) => s.trim());
        const bodyName = parts[parts.length - 1]?.toLowerCase() || "";
        const matchedVideoId = videoByBody.get(bodyName);
        await supabase
          .from("meta_campaign_links")
          .insert({
            fb_campaign_id: c.id,
            fb_campaign_name: c.name || "",
            client_id: client.id,
            status: matchedVideoId ? "linked" : "pending",
            video_id: matchedVideoId || null,
            decided_at: matchedVideoId ? new Date().toISOString() : null,
          })
          .then(() => {}, () => {}); // ignora conflitti duplicati (fb_campaign_id unique)
      }

      for (const c of campaigns) {
        if (existingByCampaignId.has(c.id)) {
          await supabase.from("meta_campaign_links").update({ fb_active: c.status === "ACTIVE" }).eq("fb_campaign_id", c.id);
        }
      }

      const { data: allLinks } = await supabase
        .from("meta_campaign_links")
        .select("fb_campaign_id, status, video_id, principal_fb_ad_id, videos(name)")
        .in("fb_campaign_id", fbCampaignIds.length ? fbCampaignIds : ["__none__"]);

      const allLinksByCampaignId = new Map((allLinks || []).map((l: any) => [l.fb_campaign_id, l]));
      for (const c of clientCampaigns) {
        const link: any = allLinksByCampaignId.get(c.id);
        c.libraryStatus = link?.status || "pending";
        c.libraryVideoId = link?.video_id || null;
        c.libraryVideoName = link?.videos?.name || null;
        c.principalFbAdId = link?.principal_fb_ad_id || null;
      }
    }

    const clientIdParam = req.nextUrl.searchParams.get("clientId");
    const requestingClient =
      (clients || []).length === 1 ? clients![0] : (clients || []).find((c) => c.id === clientIdParam) || (clients || [])[0];
    const responseCampaigns = requestingClient?.meta_campaign_prefix
      ? campaigns.filter((c) => c.name?.includes(requestingClient.meta_campaign_prefix))
      : campaigns;

    return NextResponse.json({ currency, campaigns: responseCampaigns });
  } catch (e) {
    console.error("Meta campaigns error:", e);
    return NextResponse.json({ error: "Errore nella chiamata a Facebook Graph API" }, { status: 500 });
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
git add "web/src/app/api/meta/adaccounts/[adAccountId]/campaigns/route.ts"
git commit -m "feat(web): port GET /api/meta/adaccounts/:id/campaigns to Next.js route handler"
```

---

## Task 4: `GET /api/meta/campaigns/:campaignId/adsets`

**Files:**
- Create: `web/src/app/api/meta/campaigns/[campaignId]/adsets/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, extractStats, parseDateRange, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ campaignId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const tokenOrError = await requireMetaToken(ctx.supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const { campaignId } = await params;
  if (!/^\d+$/.test(campaignId)) {
    return NextResponse.json({ error: "Campaign ID non valido" }, { status: 400 });
  }

  const range = parseDateRange(req);
  if (range instanceof NextResponse) return range;

  try {
    const timeRange = JSON.stringify(range);
    const fields = `adsets.limit(100){id,name,status,effective_status,daily_budget,lifetime_budget,insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${campaignId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const raw: any[] = json.adsets?.data || [];
    const adsets = raw.map((a) => ({
      id: a.id,
      name: a.name,
      status: a.status,
      effectiveStatus: a.effective_status,
      dailyBudget: a.daily_budget != null ? Number(a.daily_budget) / 100 : null,
      ...extractStats(a),
    }));
    adsets.sort((x, y) => {
      const ax = x.status === "ACTIVE" ? 0 : 1;
      const ay = y.status === "ACTIVE" ? 0 : 1;
      if (ax !== ay) return ax - ay;
      return (x.name || "").localeCompare(y.name || "", "it", { sensitivity: "base" });
    });

    return NextResponse.json({ adsets });
  } catch (e) {
    console.error("Meta adsets error:", e);
    return NextResponse.json({ error: "Errore nel recupero ad set" }, { status: 500 });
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
git add "web/src/app/api/meta/campaigns/[campaignId]/adsets/route.ts"
git commit -m "feat(web): port GET /api/meta/campaigns/:id/adsets to Next.js route handler"
```

---

## Task 5: `GET /api/meta/adsets/:adsetId/ads`

**Files:**
- Create: `web/src/app/api/meta/adsets/[adsetId]/ads/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, extractStats, parseDateRange, getAdvideosMap, AdVideoInfo, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ adsetId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const tokenOrError = await requireMetaToken(supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const { adsetId } = await params;
  if (!/^\d+$/.test(adsetId)) {
    return NextResponse.json({ error: "Adset ID non valido" }, { status: 400 });
  }

  const range = parseDateRange(req);
  if (range instanceof NextResponse) return range;

  try {
    const timeRange = JSON.stringify(range);
    const fields = `campaign_id,ads.limit(100){id,name,status,effective_status,creative{thumbnail_url,video_id,image_url,object_story_spec{video_data{video_id}},asset_feed_spec{videos}},insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adsetId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const raw: any[] = json.ads?.data || [];

    const adAccountId = req.nextUrl.searchParams.get("adAccountId") || "";
    const advideosMap = /^act_\d+$/.test(adAccountId) ? await getAdvideosMap(adAccountId, token) : new Map<string, AdVideoInfo>();

    const ads = raw.map((a) => {
      const storyVideoId: string | null = a.creative?.object_story_spec?.video_data?.video_id || null;
      const creativeVideoId: string | null = a.creative?.video_id || null;
      const assetFeedVideoId: string | null = a.creative?.asset_feed_spec?.videos?.[0]?.video_id || null;
      const videoId = storyVideoId || creativeVideoId || assetFeedVideoId;

      let advideoInfo = storyVideoId ? advideosMap.get(storyVideoId) : null;
      if (!advideoInfo && creativeVideoId) advideoInfo = advideosMap.get(creativeVideoId);
      if (!advideoInfo && assetFeedVideoId) advideoInfo = advideosMap.get(assetFeedVideoId);

      return {
        id: a.id,
        name: a.name,
        status: a.status,
        effectiveStatus: a.effective_status,
        thumbnailUrl: a.creative?.thumbnail_url || a.creative?.image_url || null,
        videoId,
        sourceUrl: advideoInfo?.source || null,
        permalinkUrl: advideoInfo?.permalinkUrl || null,
        ...extractStats(a),
      };
    });
    ads.sort((x, y) => {
      const ax = x.status === "ACTIVE" ? 0 : 1;
      const ay = y.status === "ACTIVE" ? 0 : 1;
      if (ax !== ay) return ax - ay;
      return (x.name || "").localeCompare(y.name || "", "it", { sensitivity: "base" });
    });

    // TRACKING puro MetaAdLink
    const fbCampaignId: string | undefined = json.campaign_id;
    if (/^act_\d+$/.test(adAccountId) && fbCampaignId) {
      const { data: client } = await supabase.from("clients").select("id").eq("meta_ad_account_id", adAccountId).limit(1).maybeSingle();
      if (client) {
        const toUpsert = ads.map((a) => ({
          fb_ad_id: a.id,
          fb_ad_name: a.name || "",
          fb_adset_id: adsetId,
          fb_campaign_id: fbCampaignId,
          client_id: client.id,
        }));
        if (toUpsert.length) {
          await supabase.from("meta_ad_links").upsert(toUpsert, { onConflict: "fb_ad_id", ignoreDuplicates: true });
        }
      }
    }

    return NextResponse.json({ ads });
  } catch (e) {
    console.error("Meta ads error:", e);
    return NextResponse.json({ error: "Errore nel recupero ads" }, { status: 500 });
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
git add "web/src/app/api/meta/adsets/[adsetId]/ads/route.ts"
git commit -m "feat(web): port GET /api/meta/adsets/:id/ads to Next.js route handler"
```

---

## Task 6: `GET /api/meta/videos/:videoId/source`

**Files:**
- Create: `web/src/app/api/meta/videos/[videoId]/source/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, getAdvideosMap, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ videoId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const tokenOrError = await requireMetaToken(ctx.supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const { videoId } = await params;
  if (!/^\d+$/.test(videoId)) {
    return NextResponse.json({ error: "Video ID non valido" }, { status: 400 });
  }

  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${videoId}?fields=source,picture,permalink_url,embed_html,embeddable&access_token=${encodeURIComponent(token)}`;
    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    let embedSrc: string | null = null;
    if (typeof json.embed_html === "string") {
      const match = json.embed_html.match(/src="([^"]+)"/);
      if (match) embedSrc = match[1].replace(/&amp;/g, "&");
    }

    const permalinkUrl: string | null = json.permalink_url || null;
    const isReel = !!permalinkUrl && permalinkUrl.startsWith("/reel/");

    let source: string | null = json.source || null;
    const adAccountId = req.nextUrl.searchParams.get("adAccountId") || "";
    if (!source && /^act_\d+$/.test(adAccountId)) {
      const advideosMap = await getAdvideosMap(adAccountId, token);
      const info = advideosMap.get(videoId);
      if (info?.source) source = info.source;
    }

    return NextResponse.json({
      source,
      picture: json.picture || null,
      permalinkUrl,
      embedSrc: isReel ? null : embedSrc,
      isReel,
      embeddable: json.embeddable !== false,
    });
  } catch (e) {
    console.error("Meta video source error:", e);
    return NextResponse.json({ error: "Errore nel recupero del video" }, { status: 500 });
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
git add "web/src/app/api/meta/videos/[videoId]/source/route.ts"
git commit -m "feat(web): port GET /api/meta/videos/:id/source to Next.js route handler"
```

---

## Task 7: `POST /api/meta/campaign-link/:fbCampaignId/link-with-video` e `PATCH /api/meta/campaign-link/:fbCampaignId`

**Files:**
- Create: `web/src/app/api/meta/campaign-link/[fbCampaignId]/link-with-video/route.ts`
- Create: `web/src/app/api/meta/campaign-link/[fbCampaignId]/route.ts`

- [ ] **Step 1: Scrivere `link-with-video/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function POST(req: NextRequest, { params }: { params: Promise<{ fbCampaignId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { fbCampaignId } = await params;

  if (!/^\d+$/.test(fbCampaignId)) {
    return NextResponse.json({ error: "fbCampaignId non valido" }, { status: 400 });
  }

  const body = await req.json();
  const { videoId, principalFbAdId, fbVideoId } = body || {};
  if (!videoId || !principalFbAdId) {
    return NextResponse.json({ error: "videoId e principalFbAdId richiesti" }, { status: 400 });
  }

  const { data: video } = await supabase.from("videos").select("*").eq("id", String(videoId)).single();
  if (!video) {
    return NextResponse.json({ error: "Video non trovato in libreria" }, { status: 404 });
  }
  const { data: link } = await supabase.from("meta_campaign_links").select("*").eq("fb_campaign_id", fbCampaignId).single();
  if (!link) {
    return NextResponse.json({ error: "Campagna non sincronizzata col DB" }, { status: 404 });
  }

  if (fbVideoId && !video.meta_fb_video_id) {
    await supabase.from("videos").update({ meta_fb_video_id: String(fbVideoId) }).eq("id", video.id);
  }

  const { data: updated, error } = await supabase
    .from("meta_campaign_links")
    .update({
      status: "linked",
      video_id: video.id,
      principal_fb_ad_id: String(principalFbAdId),
      decided_at: new Date().toISOString(),
    })
    .eq("fb_campaign_id", fbCampaignId)
    .select()
    .single();

  if (error) {
    console.error("Link with video error:", error);
    return NextResponse.json({ error: "Errore sincronizzazione campagna" }, { status: 500 });
  }

  return NextResponse.json({
    fbCampaignId: updated.fb_campaign_id,
    status: updated.status,
    videoId: updated.video_id,
    videoName: video.name,
    principalFbAdId: updated.principal_fb_ad_id,
    matchSource: "manualConfirm",
    isNewImport: false,
  });
}
```

- [ ] **Step 2: Scrivere `route.ts` (PATCH)**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ fbCampaignId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { fbCampaignId } = await params;

  if (!/^\d+$/.test(fbCampaignId)) {
    return NextResponse.json({ error: "fbCampaignId non valido" }, { status: 400 });
  }

  const body = await req.json();
  const { status } = body || {};
  if (status !== "pending" && status !== "ignored") {
    return NextResponse.json({ error: "status ammessi in questo endpoint: 'pending' | 'ignored'" }, { status: 400 });
  }

  const { data: existing } = await supabase.from("meta_campaign_links").select("id").eq("fb_campaign_id", fbCampaignId).single();
  if (!existing) {
    return NextResponse.json({ error: "Campagna non sincronizzata (apri prima la scheda cliente)" }, { status: 404 });
  }

  const update: any = {
    status,
    decided_at: status === "pending" ? null : new Date().toISOString(),
  };
  if (status === "pending") {
    update.video_id = null;
    update.principal_fb_ad_id = null;
  }

  const { data: updated, error } = await supabase
    .from("meta_campaign_links")
    .update(update)
    .eq("fb_campaign_id", fbCampaignId)
    .select()
    .single();

  if (error) {
    console.error("PATCH campaign-link error:", error);
    return NextResponse.json({ error: "Errore aggiornamento stato campagna" }, { status: 500 });
  }

  return NextResponse.json({
    fbCampaignId: updated.fb_campaign_id,
    status: updated.status,
    videoId: updated.video_id,
    decidedAt: updated.decided_at,
  });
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
git add web/src/app/api/meta/campaign-link/
git commit -m "feat(web): port campaign-link link-with-video and PATCH status to Next.js route handlers"
```

---

## Task 8: `GET /api/meta/videos-kpis`

**Files:**
- Create: `web/src/app/api/meta/videos-kpis/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, parseDateRange, getInsightsForAccount, CampaignInsights } from "@/lib/meta-helpers";

export async function GET(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const tokenOrError = await requireMetaToken(supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const range = parseDateRange(req);
  if (range instanceof NextResponse) return range;

  try {
    const { data: links } = await supabase
      .from("meta_campaign_links")
      .select("fb_campaign_id, client_id, video_id, clients(id, name, meta_ad_account_id)")
      .eq("status", "linked")
      .not("video_id", "is", null);

    if (!links || links.length === 0) return NextResponse.json({});

    const accountIds = Array.from(
      new Set(links.map((l: any) => l.clients?.meta_ad_account_id).filter((x: any): x is string => !!x))
    );

    const insightsByAccount = new Map<string, Map<string, CampaignInsights>>();
    await Promise.all(
      accountIds.map(async (acc) => {
        const m = await getInsightsForAccount(acc, range.since, range.until, token);
        insightsByAccount.set(acc, m);
      })
    );

    interface ClientAgg {
      id: string;
      nome: string;
      spend: number;
      clicks: number;
      impressions: number;
      leads: number;
      campaignCount: number;
    }
    interface VideoAgg {
      spend: number;
      clicks: number;
      impressions: number;
      leads: number;
      campaignCount: number;
      clientsMap: Map<string, ClientAgg>;
    }
    const byVideo = new Map<string, VideoAgg>();

    for (const link of links as any[]) {
      const accId = link.clients?.meta_ad_account_id;
      if (!accId || !link.video_id) continue;
      const ins = insightsByAccount.get(accId)?.get(link.fb_campaign_id);
      const spend = ins?.spend ?? 0;
      const clicks = ins?.clicks ?? 0;
      const imps = ins?.impressions ?? 0;
      const leads = ins?.leads ?? 0;

      const v = byVideo.get(link.video_id) || { spend: 0, clicks: 0, impressions: 0, leads: 0, campaignCount: 0, clientsMap: new Map() };
      v.spend += spend;
      v.clicks += clicks;
      v.impressions += imps;
      v.leads += leads;
      v.campaignCount += 1;

      const c = v.clientsMap.get(link.client_id) || {
        id: link.client_id,
        nome: link.clients?.name || "",
        spend: 0,
        clicks: 0,
        impressions: 0,
        leads: 0,
        campaignCount: 0,
      };
      c.spend += spend;
      c.clicks += clicks;
      c.impressions += imps;
      c.leads += leads;
      c.campaignCount += 1;
      v.clientsMap.set(link.client_id, c);

      byVideo.set(link.video_id, v);
    }

    const out: Record<string, any> = {};
    for (const [videoId, v] of byVideo.entries()) {
      const ctr = v.impressions > 0 ? (v.clicks / v.impressions) * 100 : 0;
      const cpl = v.leads > 0 ? v.spend / v.leads : null;
      const clients = Array.from(v.clientsMap.values())
        .map((c) => ({
          id: c.id,
          nome: c.nome,
          spend: c.spend,
          clicks: c.clicks,
          impressions: c.impressions,
          leads: c.leads,
          ctr: c.impressions > 0 ? (c.clicks / c.impressions) * 100 : 0,
          cpl: c.leads > 0 ? c.spend / c.leads : null,
          campaignCount: c.campaignCount,
        }))
        .sort((a, b) => b.spend - a.spend);
      out[videoId] = {
        spend: v.spend,
        clicks: v.clicks,
        impressions: v.impressions,
        leads: v.leads,
        ctr,
        cpl,
        campaignCount: v.campaignCount,
        clientCount: clients.length,
        clients,
      };
    }

    return NextResponse.json(out);
  } catch (e) {
    console.error("videos-kpis error:", e);
    return NextResponse.json({ error: "Errore aggregazione KPI video" }, { status: 500 });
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
git add web/src/app/api/meta/videos-kpis/route.ts
git commit -m "feat(web): port GET /api/meta/videos-kpis to Next.js route handler"
```

---

## Task 9: `GET /api/meta/clienti-kpis`

**Files:**
- Create: `web/src/app/api/meta/clienti-kpis/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, parseDateRange, getInsightsForAccount, CampaignInsights } from "@/lib/meta-helpers";

export async function GET(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const tokenOrError = await requireMetaToken(supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const range = parseDateRange(req);
  if (range instanceof NextResponse) return range;

  try {
    const { data: links } = await supabase
      .from("meta_campaign_links")
      .select("fb_campaign_id, client_id, video_id, clients(id, name, meta_ad_account_id), videos(id, name)")
      .neq("status", "ignored");

    if (!links || links.length === 0) return NextResponse.json({});

    const accountIds = Array.from(
      new Set(links.map((l: any) => l.clients?.meta_ad_account_id).filter((x: any): x is string => !!x))
    );
    const insightsByAccount = new Map<string, Map<string, CampaignInsights>>();
    await Promise.all(
      accountIds.map(async (acc) => {
        const m = await getInsightsForAccount(acc, range.since, range.until, token);
        insightsByAccount.set(acc, m);
      })
    );

    interface VideoAgg {
      id: string;
      name: string;
      spend: number;
      clicks: number;
      impressions: number;
      leads: number;
    }
    interface ClienteAgg {
      spend: number;
      clicks: number;
      impressions: number;
      leads: number;
      campaignCount: number;
      videosMap: Map<string, VideoAgg>;
    }
    const byCliente = new Map<string, ClienteAgg>();

    for (const link of links as any[]) {
      const accId = link.clients?.meta_ad_account_id;
      if (!accId) continue;
      const ins = insightsByAccount.get(accId)?.get(link.fb_campaign_id);
      const spend = ins?.spend ?? 0;
      const clicks = ins?.clicks ?? 0;
      const imps = ins?.impressions ?? 0;
      const leads = ins?.leads ?? 0;

      const c = byCliente.get(link.client_id) || { spend: 0, clicks: 0, impressions: 0, leads: 0, campaignCount: 0, videosMap: new Map() };
      c.spend += spend;
      c.clicks += clicks;
      c.impressions += imps;
      c.leads += leads;
      c.campaignCount += 1;

      if (link.video_id && link.videos) {
        const v = c.videosMap.get(link.video_id) || { id: link.videos.id, name: link.videos.name, spend: 0, clicks: 0, impressions: 0, leads: 0 };
        v.spend += spend;
        v.clicks += clicks;
        v.impressions += imps;
        v.leads += leads;
        c.videosMap.set(link.video_id, v);
      }
      byCliente.set(link.client_id, c);
    }

    const out: Record<string, any> = {};
    for (const [clientId, c] of byCliente.entries()) {
      const ctr = c.impressions > 0 ? (c.clicks / c.impressions) * 100 : 0;
      const cpl = c.leads > 0 ? c.spend / c.leads : null;
      const videos = Array.from(c.videosMap.values())
        .map((v) => ({ ...v, cpl: v.leads > 0 ? v.spend / v.leads : null }))
        .sort((a, b) => b.spend - a.spend);
      out[clientId] = {
        spend: c.spend,
        clicks: c.clicks,
        impressions: c.impressions,
        leads: c.leads,
        ctr,
        cpl,
        campaignCount: c.campaignCount,
        videoCount: videos.length,
        videos,
      };
    }

    return NextResponse.json(out);
  } catch (e) {
    console.error("clienti-kpis error:", e);
    return NextResponse.json({ error: "Errore aggregazione KPI clienti" }, { status: 500 });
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
git add web/src/app/api/meta/clienti-kpis/route.ts
git commit -m "feat(web): port GET /api/meta/clienti-kpis to Next.js route handler"
```

---

## Task 10: `GET /api/meta/clienti/:clientId/kpis-timeseries`

**Files:**
- Create: `web/src/app/api/meta/clienti/[clientId]/kpis-timeseries/route.ts`

- [ ] **Step 1: Scrivere il route handler**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, parseDateRange, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ clientId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const tokenOrError = await requireMetaToken(supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const range = parseDateRange(req);
  if (range instanceof NextResponse) return range;

  const { clientId } = await params;

  try {
    const { data: client } = await supabase
      .from("clients")
      .select("*, meta_campaign_links(fb_campaign_id, status)")
      .eq("id", clientId)
      .single();

    if (!client) {
      return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
    }
    const adAccountId = client.meta_ad_account_id;
    if (!adAccountId) return NextResponse.json([]);

    const linkedCampIds = new Set(
      (client.meta_campaign_links || []).filter((l: any) => l.status === "linked").map((l: any) => l.fb_campaign_id)
    );
    if (linkedCampIds.size === 0) return NextResponse.json([]);

    const timeRange = JSON.stringify(range);
    const fields = "campaign_id,date_start,spend,clicks,impressions,actions";
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}/insights?level=campaign&time_increment=1&fields=${encodeURIComponent(fields)}&time_range=${encodeURIComponent(timeRange)}&limit=500&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const byDate = new Map<string, { spend: number; clicks: number; impressions: number; leads: number }>();
    for (const row of (json.data || []) as any[]) {
      if (!linkedCampIds.has(String(row.campaign_id))) continue;
      const date = String(row.date_start);
      const leadAction = Array.isArray(row.actions) ? row.actions.find((a: any) => a.action_type === "lead") : null;
      const cur = byDate.get(date) || { spend: 0, clicks: 0, impressions: 0, leads: 0 };
      cur.spend += row.spend != null ? Number(row.spend) : 0;
      cur.clicks += row.clicks != null ? Number(row.clicks) : 0;
      cur.impressions += row.impressions != null ? Number(row.impressions) : 0;
      cur.leads += leadAction ? Number(leadAction.value) : 0;
      byDate.set(date, cur);
    }

    const series = Array.from(byDate.entries())
      .map(([date, v]) => ({ date, spend: v.spend, clicks: v.clicks, impressions: v.impressions, leads: v.leads, cpl: v.leads > 0 ? v.spend / v.leads : null }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return NextResponse.json(series);
  } catch (e) {
    console.error("kpis-timeseries error:", e);
    return NextResponse.json({ error: "Errore nel calcolo delle KPI giornaliere" }, { status: 500 });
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
git add "web/src/app/api/meta/clienti/[clientId]/kpis-timeseries/route.ts"
git commit -m "feat(web): port GET /api/meta/clienti/:id/kpis-timeseries to Next.js route handler"
```

---

## Task 11: Verifica finale

**Files:**
- Nessuno (solo verifica)

- [ ] **Step 1: Build di produzione**

```bash
cd /Users/sebastiano/Desktop/edilflow-creative/web
npm run build 2>&1 | tail -40
```

Expected: build completata senza errori, tutte le route `/api/meta/*` (9 nuove) elencate nell'output.

## Verification Checklist

- [ ] `npx tsc --noEmit` pulito in `web/`
- [ ] `npm run build` completa senza errori
- [ ] 9 route `/api/meta/*` registrate (adaccounts, adaccounts/[id]/campaigns, campaigns/[id]/adsets, adsets/[id]/ads, videos/[id]/source, campaign-link/[id]/link-with-video, campaign-link/[id], videos-kpis, clienti-kpis, clienti/[id]/kpis-timeseries)
- [ ] `link-by-fb-video` esplicitamente NON portato, documentato come dipendenza di Fase 4
