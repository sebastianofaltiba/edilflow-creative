import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data: videos, error } = await supabase
    .from("videos")
    .select("*, video_usps(usps(id, label)), video_actors(confidence, actors(id, name, gender, region))")
    .order("name");

  if (error) {
    console.error("Get videos error:", error);
    return NextResponse.json({ error: "Failed to fetch videos" }, { status: 500 });
  }

  const result = (videos || []).map((v: any) => {
    const analysisData = v.analysis_data || {};
    const isPending = v.status === "pending_review";
    const isFailed = v.status === "analysis_failed";
    const usps = (v.video_usps || []).map((r: any) => r.usps).filter(Boolean);
    const actors = (v.video_actors || []).map((r: any) => r.actors).filter(Boolean).sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));

    return {
      id: v.id,
      name: v.name,
      status: v.status,
      updatedAt: v.updated_at,
      analysisError: isFailed ? analysisData.error || "Errore sconosciuto" : null,
      description: isPending ? analysisData.description : v.description,
      duration: v.duration,
      seasonality: isPending ? analysisData.seasonality || [] : v.seasonality,
      usp: isPending ? analysisData.usp || null : usps.map((u: any) => u.label).join(", ") || null,
      usps: isPending ? (analysisData.usp ? [analysisData.usp] : []) : usps.map((u: any) => u.label),
      actors: isPending
        ? (analysisData.actors || []).map((a: any) => ({ id: a.actorId || null, name: a.name, gender: a.gender, region: a.region }))
        : actors.map((a: any) => ({ id: a.id, name: a.name, gender: a.gender, region: a.region })),
      createdAt: v.created_at,
    };
  });

  return NextResponse.json(result);
}
