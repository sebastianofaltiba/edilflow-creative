import type { SupabaseClient } from "@supabase/supabase-js";
import { getFileAsBase64, getSignedStorageUrl } from "@/lib/storage";
import { analyzeVideo } from "@/lib/video/gemini";
import { detectActorCandidates, ActorCandidate } from "@/lib/video/face-recognition";

// WASM-based face detection runs on CPU (no GPU acceleration in serverless) and can be
// slow on longer videos or many frames. The whole route has a 300s maxDuration (vercel.json);
// if face recognition alone ran that long it would starve the Gemini analysis that follows
// and leave the video stuck in "analyzing" forever (function killed mid-flight, catch block
// never runs). Bail out after a fixed budget so the rest of the pipeline still gets a chance
// to finish — worse to lose face candidates than to lose the whole analysis.
const FACE_RECOGNITION_BUDGET_MS = 150_000;
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

export async function triggerAnalysis(
  supabase: SupabaseClient,
  videoId: string,
  storageUrl: string,
  preSelectedUsp?: string,
  preSelectedActorIds?: string[]
) {
  try {
    console.log(`⏳ [checkpoint] triggerAnalysis start for video ${videoId}`);
    const videoUrl = await getSignedStorageUrl(supabase, storageUrl);
    console.log(`✓ [checkpoint] got signed URL`);

    const { data: usps } = await supabase.from("usps").select("label, description");
    const uspOptions = await Promise.all(
      (usps || []).map(async (u: any) => {
        const { data: examples } = await supabase
          .from("videos")
          .select("name, description, video_usps!inner(usp_id)")
          .eq("status", "completed")
          .not("description", "is", null)
          .order("created_at", { ascending: false })
          .limit(3);
        return {
          label: u.label,
          description: u.description,
          examples: (examples || []).map((v: any) => ({ title: v.name, description: v.description || "" })),
        };
      })
    );

    let candidates: ActorCandidate[] = [];
    if (!(preSelectedActorIds && preSelectedActorIds.length > 0)) {
      try {
        console.log(`⏳ [checkpoint] detectActorCandidates start (budget ${FACE_RECOGNITION_BUDGET_MS}ms)`);
        candidates = await withTimeout(detectActorCandidates(supabase, videoUrl, videoId), FACE_RECOGNITION_BUDGET_MS, "detectActorCandidates");
        console.log(`✓ [checkpoint] detectActorCandidates done (${candidates.length} candidates)`);
      } catch (err) {
        console.warn(`⚠️  Face recognition failed for ${videoId}, proceeding without:`, err);
      }
    }

    const candidateRecords = candidates.map((c, i) => ({ ...c, tempId: `cand-${i + 1}` }));

    const candidatePhotos: { tempId: string; photoBuffer: Buffer; mimeType: string }[] = [];
    for (const c of candidateRecords) {
      if (!c.photoStorageUrl) continue;
      try {
        const { data, mimeType } = await getFileAsBase64(supabase, c.photoStorageUrl);
        candidatePhotos.push({ tempId: c.tempId, photoBuffer: Buffer.from(data, "base64"), mimeType });
      } catch {
        console.warn(`⚠️  Could not load candidate photo ${c.photoStorageUrl}`);
      }
    }

    const partialData: { usp?: string } = {};
    if (preSelectedUsp) partialData.usp = preSelectedUsp;

    console.log(`⏳ [checkpoint] analyzeVideo (Gemini) start`);
    const analysis: any = await analyzeVideo(videoUrl, uspOptions, candidatePhotos, partialData);
    console.log(`✓ [checkpoint] analyzeVideo (Gemini) done`);

    const candidateAnalysisById = new Map((analysis.candidateAnalysis || []).map((a: any) => [a.tempId, a]));
    const enrichedCandidates = candidateRecords.map((c) => {
      const g = candidateAnalysisById.get(c.tempId) as any;
      return {
        tempId: c.tempId,
        actorId: c.actorId,
        isNew: c.isNew,
        photoStorageUrl: c.photoStorageUrl,
        photoIsTempDraft: c.photoIsTempDraft,
        embedding: c.embedding,
        presencePercent: c.presencePercent,
        framesCount: c.framesCount,
        timeRange: c.timeRange,
        matchDistance: c.matchDistance,
        suggestedName: g?.suggestedName || "",
        suggestedGender: g?.gender || null,
        suggestedRegion: g?.region || null,
      };
    });

    if (preSelectedActorIds && preSelectedActorIds.length > 0) {
      const { data: selected } = await supabase.from("actors").select("*").in("id", preSelectedActorIds);
      for (const a of selected || []) {
        enrichedCandidates.push({
          tempId: `forced-${a.id}`,
          actorId: a.id,
          isNew: false,
          photoStorageUrl: a.photo_url || "",
          photoIsTempDraft: false,
          embedding: a.face_embedding || [],
          presencePercent: 100,
          framesCount: 0,
          timeRange: { start: 0, end: 0 },
          matchDistance: 0,
          suggestedName: a.name,
          suggestedGender: a.gender,
          suggestedRegion: a.region,
        });
      }
    }

    const finalAnalysisData = {
      description: analysis.description,
      spokenCopy: analysis.spokenCopy,
      hook: analysis.hook,
      body: analysis.body,
      cta: analysis.cta,
      usp: analysis.usp,
      usps: analysis.usps || (analysis.usp ? [analysis.usp] : []),
      uspReason: analysis.uspReason,
      seasonality: analysis.seasonality,
      seasonalityReason: analysis.seasonalityReason,
      duration: analysis.duration,
      candidates: enrichedCandidates,
    };

    await supabase.from("videos").update({ status: "pending_review", analysis_data: finalAnalysisData }).eq("id", videoId).eq("status", "analyzing");
    console.log(`✓ Analysis ready for review — video ${videoId}`);
  } catch (error) {
    console.error(`✗ Analysis failed for video ${videoId}:`, error);
    const msg = error instanceof Error ? error.message : String(error);
    await supabase.from("videos").update({ status: "analysis_failed", analysis_data: { error: msg } }).eq("id", videoId).eq("status", "analyzing");
  }
}
