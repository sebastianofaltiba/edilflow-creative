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
