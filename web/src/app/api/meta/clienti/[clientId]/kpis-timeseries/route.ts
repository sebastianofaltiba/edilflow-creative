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
