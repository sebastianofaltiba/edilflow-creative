import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl } from "@/lib/storage";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  if (video.status === "pending_review") {
    const analysis = video.analysis_data as any;
    if (analysis?.candidates) {
      for (const c of analysis.candidates) {
        if (c.photoStorageUrl) {
          try {
            c.photoUrl = await getSignedStorageUrl(supabase, c.photoStorageUrl);
          } catch {}
        }
      }
    }
    return NextResponse.json({ id: video.id, name: video.name, status: "pending_review", analysis });
  }

  if (video.status === "analysis_failed") {
    const data = video.analysis_data as any;
    return NextResponse.json({ id: video.id, name: video.name, status: "analysis_failed", error: data?.error || "Errore sconosciuto" });
  }

  if (video.status === "completed") {
    const { data: usps } = await supabase.from("video_usps").select("usps(label)").eq("video_id", id);
    const { data: actors } = await supabase.from("video_actors").select("confidence, actors(id, name, gender, region)").eq("video_id", id);
    return NextResponse.json({
      id: video.id,
      name: video.name,
      status: "completed",
      description: video.description,
      seasonality: video.seasonality,
      usps: (usps || []).map((u: any) => u.usps?.label).filter(Boolean),
      actors: (actors || []).map((va: any) => ({ id: va.actors?.id, name: va.actors?.name, gender: va.actors?.gender, region: va.actors?.region, confidence: va.confidence })),
    });
  }

  return NextResponse.json({ id: video.id, name: video.name, status: "analyzing" });
}
