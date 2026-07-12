import { NextResponse } from "next/server";
import { after } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { triggerAnalysis } from "@/lib/video/trigger-analysis";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  await supabase.from("videos").update({ status: "analyzing", analysis_data: null }).eq("id", id);
  after(() => triggerAnalysis(supabase, id, video.storage_url));

  return NextResponse.json({ success: true, status: "analyzing" });
}
