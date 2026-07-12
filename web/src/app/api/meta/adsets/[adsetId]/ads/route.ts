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
