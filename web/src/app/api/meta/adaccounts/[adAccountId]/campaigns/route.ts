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
