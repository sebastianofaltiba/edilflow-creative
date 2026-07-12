import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/api-auth";
import { promoteDraftToActorPhoto, deleteFromStorage } from "@/lib/storage";

const VideoConfirmSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  spokenCopy: z.string().nullable().optional(),
  hook: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  cta: z.string().nullable().optional(),
  uspLabels: z.array(z.string().min(1)).min(1, "Almeno una USP richiesta"),
  seasonality: z.array(z.string()).default([]),
  actors: z
    .array(
      z.object({
        actorId: z.string().optional(),
        name: z.string().optional(),
        gender: z.string().nullable().optional(),
        region: z.string().nullable().optional(),
        confidence: z.number().optional(),
        embedding: z.array(z.number()).optional(),
        photoStorageUrl: z.string().optional(),
        photoIsTempDraft: z.boolean().optional(),
      })
    )
    .default([]),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const validation = VideoConfirmSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ errors: validation.error.flatten() }, { status: 400 });
  }
  const { name, description, spokenCopy, hook, body: bodyField, cta, uspLabels, seasonality, actors } = validation.data;

  const { data: video } = await supabase.from("videos").select("*").eq("id", id).single();
  if (!video) {
    return NextResponse.json({ error: "Video not found" }, { status: 404 });
  }

  const { data: usps } = await supabase.from("usps").select("id").in("label", uspLabels);
  if (!usps || usps.length === 0) {
    return NextResponse.json({ error: `Nessuna USP trovata per: ${uspLabels.join(", ")}` }, { status: 400 });
  }

  await supabase
    .from("videos")
    .update({
      ...(name && name.trim() ? { name: name.trim() } : {}),
      description: description ?? null,
      spoken_copy: spokenCopy ?? null,
      hook: hook ?? null,
      body: bodyField ?? null,
      cta: cta ?? null,
      seasonality,
      status: "completed",
      analysis_data: null,
    })
    .eq("id", id);

  await supabase.from("video_usps").delete().eq("video_id", id);
  await supabase.from("video_usps").insert(usps.map((u) => ({ video_id: id, usp_id: u.id })));

  await supabase.from("video_actors").delete().eq("video_id", id);

  const allDrafts: string[] = ((video.analysis_data as any)?.candidates || [])
    .filter((c: any) => c.photoIsTempDraft && c.photoStorageUrl)
    .map((c: any) => c.photoStorageUrl);
  const draftsToKeep = new Set<string>();

  for (const a of actors ?? []) {
    let actorId: string;

    if (a.actorId) {
      actorId = a.actorId;
      const updates: any = {};
      if (a.name) updates.name = a.name.trim();
      if (a.gender !== undefined) updates.gender = a.gender === "?" || !a.gender ? null : a.gender;
      if (a.region !== undefined) updates.region = a.region || null;
      if (Object.keys(updates).length > 0) {
        await supabase.from("actors").update(updates).eq("id", actorId);
      }
    } else {
      let photoUrl: string | null = null;
      if (a.photoStorageUrl) {
        if (a.photoIsTempDraft) {
          photoUrl = await promoteDraftToActorPhoto(supabase, a.photoStorageUrl, a.name || "actor");
          draftsToKeep.add(a.photoStorageUrl);
        } else {
          photoUrl = a.photoStorageUrl;
        }
      }
      const { data: created } = await supabase
        .from("actors")
        .insert({
          name: a.name || "Senza nome",
          gender: a.gender === "?" || !a.gender ? null : a.gender,
          region: a.region || null,
          photo_url: photoUrl,
          face_embedding: Array.isArray(a.embedding) ? a.embedding : [],
        })
        .select()
        .single();
      actorId = created!.id;
    }

    await supabase.from("video_actors").insert({ video_id: id, actor_id: actorId, confidence: a.confidence ?? 0.9 });
  }

  for (const draftKey of allDrafts) {
    if (!draftsToKeep.has(draftKey)) {
      await deleteFromStorage(supabase, draftKey);
    }
  }

  return NextResponse.json({ success: true });
}
