import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl, deleteFromStorage } from "@/lib/storage";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase
    .from("videos")
    .select("*, video_usps(usps(id, label)), video_actors(confidence, actors(id, name, gender, region))")
    .eq("id", id)
    .single();

  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const videoUrl = await getSignedStorageUrl(supabase, video.storage_url);
  const usps = (video.video_usps || []).map((r: any) => r.usps).filter(Boolean);

  return NextResponse.json({
    id: video.id,
    name: video.name,
    description: video.description,
    spokenCopy: video.spoken_copy,
    hook: video.hook,
    body: video.body,
    cta: video.cta,
    duration: video.duration,
    seasonality: video.seasonality,
    usp: usps.map((u: any) => u.label).join(", ") || null,
    usps: usps.map((u: any) => u.label),
    videoUrl,
    actors: (video.video_actors || []).map((va: any) => ({ id: va.actors?.id, name: va.actors?.name, gender: va.actors?.gender, region: va.actors?.region, confidence: va.confidence })),
    createdAt: video.created_at,
  });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const candidates = ((video.analysis_data as any)?.candidates || []) as any[];
  for (const c of candidates) {
    if (c.photoIsTempDraft && c.photoStorageUrl) {
      await deleteFromStorage(supabase, c.photoStorageUrl);
    }
  }

  const { error } = await supabase.from("videos").delete().eq("id", id);
  if (error) {
    console.error("Delete video error:", error);
    return NextResponse.json({ error: "Failed to delete video" }, { status: 500 });
  }
  await deleteFromStorage(supabase, video.storage_url);

  return NextResponse.json({ success: true });
}
