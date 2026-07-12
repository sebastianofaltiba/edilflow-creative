import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, getAdvideosMap } from "@/lib/meta-helpers";
import { createFingerprint, uploadToStorage, getSignedStorageUrl } from "@/lib/storage";
import { findDuplicateVideo, computeAllSignatures } from "@/lib/video/deduplication";
import { triggerAnalysis } from "@/lib/video/trigger-analysis";

async function downloadVideoBuffer(url: string): Promise<Buffer> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download MP4 fallito: HTTP ${resp.status}`);
  const ab = await resp.arrayBuffer();
  return Buffer.from(ab);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ fbCampaignId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { fbCampaignId } = await params;

  if (!/^\d+$/.test(fbCampaignId)) {
    return NextResponse.json({ error: "fbCampaignId non valido" }, { status: 400 });
  }

  const body = await req.json();
  const { fbVideoId, principalFbAdId, skipDedup } = body || {};
  if (!fbVideoId || !principalFbAdId) {
    return NextResponse.json({ error: "fbVideoId e principalFbAdId richiesti" }, { status: 400 });
  }

  const { data: link } = await supabase
    .from("meta_campaign_links")
    .select("*, clients(*)")
    .eq("fb_campaign_id", fbCampaignId)
    .single();

  if (!link) {
    return NextResponse.json({ error: "Campagna non ancora sincronizzata col DB (riapri la scheda cliente)" }, { status: 404 });
  }

  let video: any = null;
  let matchSource: "metaFbVideoId" | "fingerprint" | "audioFingerprint" | "faceSignature" | "import" = "metaFbVideoId";

  const { data: existingByFbId } = await supabase.from("videos").select("*").eq("meta_fb_video_id", String(fbVideoId)).maybeSingle();
  video = existingByFbId;

  if (!video) {
    const tokenOrError = await requireMetaToken(supabase);
    if (tokenOrError instanceof NextResponse) return tokenOrError;
    const token = tokenOrError;

    const adAccountId = link.clients?.meta_ad_account_id;
    if (!adAccountId) {
      return NextResponse.json({ error: "Configurazione Facebook mancante (ad account)" }, { status: 503 });
    }
    const advideosMap = await getAdvideosMap(adAccountId, token);
    const info = advideosMap.get(String(fbVideoId));
    const sourceUrl = info?.source || null;
    if (!sourceUrl) {
      return NextResponse.json(
        { error: "Video non disponibile in /advideos (potrebbe essere un Reel sponsorizzato non scaricabile via API)." },
        { status: 404 }
      );
    }

    let buf: Buffer;
    try {
      buf = await downloadVideoBuffer(sourceUrl);
    } catch (e) {
      return NextResponse.json({ error: `Download da Facebook fallito: ${e instanceof Error ? e.message : "errore"}` }, { status: 502 });
    }

    const byteFingerprint = createFingerprint(buf);

    if (!skipDedup) {
      const dup = await findDuplicateVideo(supabase, byteFingerprint, buf);
      if (dup) {
        const { data: suggested } = await supabase.from("videos").select("*").eq("id", dup.videoId).single();
        let suggestedVideoUrl: string | null = null;
        if (suggested) {
          try {
            suggestedVideoUrl = await getSignedStorageUrl(supabase, suggested.storage_url);
          } catch {}
        }
        return NextResponse.json(
          {
            needsConfirmation: true,
            suggestedVideoId: dup.videoId,
            suggestedVideoName: dup.videoName,
            suggestedVideoUrl,
            fbVideoSourceUrl: sourceUrl,
            source: dup.source,
            confidence: dup.confidence,
            message: `Sembra duplicato di "${dup.videoName}".`,
          },
          { status: 409 }
        );
      }
    }

    const { data: principalAdRecord } = await supabase.from("meta_ad_links").select("fb_ad_name").eq("fb_ad_id", String(principalFbAdId)).maybeSingle();
    const defaultName = principalAdRecord?.fb_ad_name || `FB Ad ${principalFbAdId}`;
    const storagePath = `videos/${Date.now()}-${defaultName}.mp4`;
    const storageUrl = await uploadToStorage(supabase, storagePath, buf, "video/mp4");
    const sigs = await computeAllSignatures(buf);

    const { data: newVideo } = await supabase
      .from("videos")
      .insert({ name: defaultName, fingerprint: byteFingerprint, storage_url: storageUrl, duration: sigs.durationSec > 0 ? sigs.durationSec : 0 })
      .select()
      .single();

    const { data: updatedVideo } = await supabase
      .from("videos")
      .update({
        meta_fb_video_id: String(fbVideoId),
        audio_fingerprint: sigs.audioFingerprint,
        audio_fingerprint_tail: sigs.audioFingerprintTail,
        face_signature: sigs.faceSignature.length > 0 ? sigs.faceSignature : null,
        face_signatures: sigs.faceSignatures.length > 0 ? sigs.faceSignatures : null,
        face_count: sigs.faceCount,
      })
      .eq("id", newVideo!.id)
      .select()
      .single();

    video = updatedVideo;
    const videoForAnalysis = video;
    after(() =>
      triggerAnalysis(supabase, videoForAnalysis.id, storageUrl).catch((err) => {
        console.error(`Gemini analysis trigger failed for ${videoForAnalysis.id}:`, err);
      })
    );
    matchSource = "import";
  }

  const { data: updated } = await supabase
    .from("meta_campaign_links")
    .update({ status: "linked", video_id: video.id, principal_fb_ad_id: String(principalFbAdId), decided_at: new Date().toISOString() })
    .eq("fb_campaign_id", fbCampaignId)
    .select()
    .single();

  return NextResponse.json({
    fbCampaignId: updated.fb_campaign_id,
    status: updated.status,
    videoId: updated.video_id,
    videoName: video.name,
    principalFbAdId: updated.principal_fb_ad_id,
    matchSource,
    isNewImport: matchSource === "import",
  });
}
