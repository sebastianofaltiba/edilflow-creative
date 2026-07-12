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
