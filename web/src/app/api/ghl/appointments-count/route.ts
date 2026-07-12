import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_LOCATION_ID = "88a7UKCsfLSwxwfiypHw";

async function getGhlToken(supabase: any): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", "ghlAccessToken").maybeSingle();
  return data?.value ?? null;
}

export async function GET(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const token = await getGhlToken(ctx.supabase);
  if (!token) {
    return NextResponse.json({ error: "Token GHL non configurato" }, { status: 500 });
  }

  const { searchParams } = new URL(req.url);
  const calendarIds = (searchParams.get("calendarIds") || "").split(",").filter(Boolean);
  const since = searchParams.get("since") || "";
  const until = searchParams.get("until") || "";

  if (!calendarIds.length || !since || !until) {
    return NextResponse.json({ total: 0 });
  }

  const sinceDate = new Date(since + "T00:00:00Z");
  const untilDate = new Date(until + "T23:59:59Z");
  const sinceMs = sinceDate.getTime();
  const farEndMs = new Date(untilDate.getTime() + 180 * 86400000).getTime();

  let total = 0;
  for (const calId of calendarIds) {
    const url = `${GHL_BASE}/calendars/events?locationId=${GHL_LOCATION_ID}&calendarId=${encodeURIComponent(calId)}&startTime=${sinceMs}&endTime=${farEndMs}`;
    const r = await fetch(url, {
      headers: { Accept: "application/json", Version: "2021-04-15", Authorization: `Bearer ${token}` },
    });
    if (!r.ok) continue;
    const data = (await r.json()) as any;
    const events = data.events || [];
    for (const ev of events) {
      if (ev.deleted) continue;
      const added = new Date(ev.dateAdded);
      if (added >= sinceDate && added <= untilDate) total++;
    }
  }

  return NextResponse.json({ total });
}
