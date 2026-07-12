import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { deleteFromStorage } from "@/lib/storage";

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: hook } = await supabase.from("hooks").select("storage_url").eq("id", id).single();
  if (hook?.storage_url) {
    await deleteFromStorage(supabase, hook.storage_url);
  }

  const { error } = await supabase.from("hooks").delete().eq("id", id);
  if (error) {
    console.error("Delete hook error:", error);
    return NextResponse.json({ error: "Errore nell'eliminazione dell'hook" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
