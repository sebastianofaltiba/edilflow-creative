import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const { label, description } = body;

  const { data: existing, error: findError } = await supabase
    .from("usps")
    .select("id, label, description")
    .eq("id", id)
    .single();

  if (findError || !existing) {
    return NextResponse.json({ error: "USP not found" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("usps")
    .update({
      label: label || existing.label,
      description: description !== undefined ? description : existing.description,
    })
    .eq("id", id)
    .select("id, label, description")
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ error: "USP label already exists" }, { status: 409 });
    }
    console.error("Update USP error:", error);
    return NextResponse.json({ error: "Failed to update USP" }, { status: 500 });
  }

  return NextResponse.json(data);
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("usps").select("id").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "USP not found" }, { status: 404 });
  }

  const { error } = await supabase.from("usps").delete().eq("id", id);
  if (error) {
    console.error("Delete USP error:", error);
    return NextResponse.json({ error: "Failed to delete USP" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
