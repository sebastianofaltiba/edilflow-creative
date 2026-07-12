import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { uploadHookVideo, getSignedStorageUrl, deleteFromStorage } from "@/lib/storage";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: hook } = await supabase.from("hooks").select("*").eq("id", id).single();
  if (!hook) {
    return NextResponse.json({ error: "Hook non trovato" }, { status: 404 });
  }

  const formData = await req.formData();
  const video = formData.get("video") as File | null;
  if (!video) {
    return NextResponse.json({ error: "Nessun file video" }, { status: 400 });
  }

  if (hook.storage_url) {
    await deleteFromStorage(supabase, hook.storage_url);
  }

  const buffer = Buffer.from(await video.arrayBuffer());
  const storageUrl = await uploadHookVideo(supabase, hook.name, buffer, video.type || "video/mp4");
  await supabase.from("hooks").update({ storage_url: storageUrl }).eq("id", hook.id);
  const videoUrl = await getSignedStorageUrl(supabase, storageUrl);

  return NextResponse.json({ success: true, storageUrl, videoUrl });
}
