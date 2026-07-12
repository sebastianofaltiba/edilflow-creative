import { NextRequest, NextResponse } from "next/server";
import { requireAuth, requireRole } from "@/lib/api-auth";
import { getSignedStorageUrl, uploadActorPhoto } from "@/lib/storage";
import { computeEmbeddingFromBuffer } from "@/lib/video/face-recognition";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase.from("actors").select("*, video_actors(count)").order("name");
  if (error) {
    console.error("Get actors error:", error);
    return NextResponse.json({ error: "Failed to fetch actors" }, { status: 500 });
  }

  const result = await Promise.all(
    (data || []).map(async (a: any) => ({
      id: a.id,
      name: a.name,
      gender: a.gender,
      region: a.region,
      photoUrl: a.photo_url ? await getSignedStorageUrl(supabase, a.photo_url) : null,
      videoCount: a.video_actors?.[0]?.count ?? 0,
    }))
  );

  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;

  const formData = await req.formData();
  const name = String(formData.get("name") || "").trim();
  const gender = formData.get("gender") ? String(formData.get("gender")) : null;
  const region = formData.get("region") ? String(formData.get("region")) : null;
  const photo = formData.get("photo") as File | null;

  if (!name) {
    return NextResponse.json({ error: "name è richiesto" }, { status: 400 });
  }

  let photoUrl: string | null = null;
  let faceEmbedding: number[] = [];
  if (photo) {
    const buffer = Buffer.from(await photo.arrayBuffer());
    photoUrl = await uploadActorPhoto(supabase, name, buffer, photo.type || "image/jpeg");
    try {
      const embedding = await computeEmbeddingFromBuffer(buffer);
      if (embedding) faceEmbedding = Array.from(embedding);
    } catch (e) {
      console.warn("computeEmbeddingFromBuffer failed:", e instanceof Error ? e.message : e);
    }
  }

  const { data, error } = await supabase
    .from("actors")
    .insert({ name, gender, region, photo_url: photoUrl, face_embedding: faceEmbedding })
    .select()
    .single();

  if (error) {
    console.error("Create actor error:", error);
    return NextResponse.json({ error: "Failed to create actor" }, { status: 500 });
  }

  return NextResponse.json(
    { id: data.id, name: data.name, gender: data.gender, region: data.region, photoUrl: photoUrl ? await getSignedStorageUrl(supabase, photoUrl) : null, videoCount: 0 },
    { status: 201 }
  );
}
