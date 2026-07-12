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
