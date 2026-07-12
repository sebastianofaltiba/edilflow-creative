import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_LOCATION_ID = "88a7UKCsfLSwxwfiypHw";

async function getGhlToken(supabase: any): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", "ghlAccessToken").maybeSingle();
  return data?.value ?? null;
}

export async function GET(_req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const token = await getGhlToken(ctx.supabase);
  if (!token) {
    return NextResponse.json({ error: "Token GHL non configurato" }, { status: 500 });
  }

  const r = await fetch(`${GHL_BASE}/calendars/?locationId=${GHL_LOCATION_ID}`, {
    headers: { Accept: "application/json", Version: "v3", Authorization: `Bearer ${token}` },
  });
  if (!r.ok) {
    return NextResponse.json({ error: `GHL API error: ${r.status}` }, { status: r.status });
  }

  const data = (await r.json()) as any;
  const calendars = (data.calendars || [])
    .map((c: any) => ({ id: c.id, name: c.name }))
    .sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));

  return NextResponse.json({ calendars });
}
