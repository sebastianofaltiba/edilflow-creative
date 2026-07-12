import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl } from "@/lib/storage";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: video } = await supabase.from("videos").select("storage_url").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const videoUrl = await getSignedStorageUrl(supabase, video.storage_url);
  return NextResponse.json({ videoUrl });
}
