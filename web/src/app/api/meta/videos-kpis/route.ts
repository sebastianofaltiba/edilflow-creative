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
