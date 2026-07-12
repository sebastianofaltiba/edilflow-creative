import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { z } from "zod";
import { requireAuth, requireRole } from "@/lib/api-auth";
import { createFingerprint, uploadToStorage } from "@/lib/storage";
import { triggerAnalysis } from "@/lib/video/trigger-analysis";

const VideoUploadSchema = z.object({ name: z.string().min(1, "Video name is required") });

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;

  const formData = await req.formData();
  const file = formData.get("video") as File | null;
  if (!file) {
    return NextResponse.json({ error: "No video file provided" }, { status: 400 });
  }

  const validation = VideoUploadSchema.safeParse({ name: formData.get("name") });
  if (!validation.success) {
    return NextResponse.json({ errors: validation.error.flatten() }, { status: 400 });
  }
  const { name } = validation.data;

  const preSelectedUsp = (formData.get("uspLabel") as string) || undefined;
  let preSelectedActorIds: string[] = [];
  const actorIdsRaw = formData.get("actorIds") as string | null;
  if (actorIdsRaw) {
    try {
      const parsed = JSON.parse(actorIdsRaw);
      if (Array.isArray(parsed) && parsed.every((id: unknown) => typeof id === "string")) {
        preSelectedActorIds = parsed;
      }
    } catch {
      return NextResponse.json({ error: "actorIds must be a valid JSON array of strings" }, { status: 400 });
    }
  }

  const fileBuffer = Buffer.from(await file.arrayBuffer());
  const fingerprint = createFingerprint(fileBuffer);

  const { data: existingVideo } = await supabase.from("videos").select("*").eq("fingerprint", fingerprint).maybeSingle();
  if (existingVideo) {
    return NextResponse.json({ message: "Duplicate video detected", video: existingVideo }, { status: 409 });
  }

  const path = `videos/${Date.now()}-${name}`;
  const storageUrl = await uploadToStorage(supabase, path, fileBuffer, "video/mp4");

  const { data: video, error } = await supabase.from("videos").insert({ name, fingerprint, storage_url: storageUrl, duration: 0 }).select().single();
  if (error || !video) {
    console.error("Upload error:", error);
    return NextResponse.json({ error: "Failed to upload video" }, { status: 500 });
  }

  const hasUsp = !!preSelectedUsp;
  const hasActors = preSelectedActorIds.length > 0;

  if (hasUsp && hasActors) {
    const actors = preSelectedActorIds.map((id) => ({ actorId: id, name: "", confidence: 1.0 }));
    const partialAnalysis = { description: "", actors, usp: preSelectedUsp!, seasonality: [], duration: 0 };
    await supabase.from("videos").update({ status: "pending_review", analysis_data: partialAnalysis }).eq("id", video.id).eq("status", "analyzing");
    console.log(`✓ Skipped Gemini (pre-selected) — video ${video.id}`);
  } else {
    after(() => triggerAnalysis(supabase, video.id, storageUrl, preSelectedUsp, preSelectedActorIds));
  }

  return NextResponse.json({ id: video.id, name: video.name, status: "analyzing", createdAt: video.created_at });
}
