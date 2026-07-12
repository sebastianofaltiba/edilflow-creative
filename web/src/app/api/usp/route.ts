import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase
    .from("usps")
    .select("id, label, description, video_usps(count)")
    .order("label");

  if (error) {
    console.error("Get USPs error:", error);
    return NextResponse.json({ error: "Failed to fetch USPs" }, { status: 500 });
  }

  const usps = (data || []).map((u: any) => ({
    id: u.id,
    label: u.label,
    description: u.description,
    videoCount: u.video_usps?.[0]?.count ?? 0,
  }));

  return NextResponse.json(usps);
}

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const body = await req.json();
  const { label, description } = body;

  if (!label || !description) {
    return NextResponse.json({ error: "label and description are required" }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("usps")
    .insert({ label, description })
    .select("id, label, description")
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ error: "USP label already exists" }, { status: 409 });
    }
    console.error("Create USP error:", error);
    return NextResponse.json({ error: "Failed to create USP" }, { status: 500 });
  }

  return NextResponse.json({ ...data, videoCount: 0 }, { status: 201 });
}
