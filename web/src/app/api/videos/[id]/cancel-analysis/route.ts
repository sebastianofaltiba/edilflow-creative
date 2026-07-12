import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data, error } = await supabase
    .from("videos")
    .update({ status: "analysis_failed", analysis_data: { error: "Interrotta dall'utente" } })
    .eq("id", id)
    .eq("status", "analyzing")
    .select();

  if (error) {
    console.error("Cancel analysis error:", error);
    return NextResponse.json({ error: "Failed to cancel analysis" }, { status: 500 });
  }

  return NextResponse.json({ success: true, changed: data?.length ?? 0 });
}
