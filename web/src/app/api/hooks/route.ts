import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getSignedStorageUrl } from "@/lib/storage";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase
    .from("hooks")
    .select("id, name, video_id, storage_url, created_at, videos(id, name)")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Get hooks error:", error);
    return NextResponse.json({ error: "Errore nel caricamento degli hook" }, { status: 500 });
  }

  const result = await Promise.all(
    (data || []).map(async (h: any) => ({
      id: h.id,
      name: h.name,
      videoId: h.video_id,
      videoName: h.videos?.name,
      storageUrl: h.storage_url,
      videoUrl: h.storage_url ? await getSignedStorageUrl(supabase, h.storage_url) : null,
      createdAt: h.created_at,
    }))
  );

  return NextResponse.json(result);
}
