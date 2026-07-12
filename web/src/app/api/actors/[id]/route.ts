import { NextRequest, NextResponse } from "next/server";
import { requireAuth, requireRole } from "@/lib/api-auth";
import { deleteFromStorage } from "@/lib/storage";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const { name, gender, region } = body;

  const { data: existing } = await supabase.from("actors").select("*").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Actor non trovato" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("actors")
    .update({
      name: name?.trim() || existing.name,
      gender: gender !== undefined ? gender : existing.gender,
      region: region !== undefined ? region : existing.region,
    })
    .eq("id", id)
    .select()
    .single();

  if (error) {
    console.error("Update actor error:", error);
    return NextResponse.json({ error: "Failed to update actor" }, { status: 500 });
  }

  return NextResponse.json({ id: data.id, name: data.name, gender: data.gender, region: data.region });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin", "advertiser"]);
  if (roleError) return roleError;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("actors").select("photo_url").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Actor non trovato" }, { status: 404 });
  }
  if (existing.photo_url) await deleteFromStorage(supabase, existing.photo_url);

  const { error } = await supabase.from("actors").delete().eq("id", id);
  if (error) {
    console.error("Delete actor error:", error);
    return NextResponse.json({ error: "Failed to delete actor" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
