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
