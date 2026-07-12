import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";

export async function GET(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const q = (req.nextUrl.searchParams.get("q") || "").trim();
  if (q.length < 3) return NextResponse.json([]);

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&countrycodes=it&q=${encodeURIComponent(q)}`;
    const resp = await fetch(url, { headers: { "User-Agent": "EdilFlow/1.0" } });
    if (!resp.ok) return NextResponse.json([]);
    const data: any = await resp.json();
    const items = Array.isArray(data)
      ? data
          .map((d: any) => ({ displayName: d.display_name, lat: parseFloat(d.lat), lon: parseFloat(d.lon), type: d.type }))
          .filter((d: any) => !Number.isNaN(d.lat) && !Number.isNaN(d.lon))
      : [];
    return NextResponse.json(items);
  } catch (e) {
    console.warn("Geocode-suggest failed:", e instanceof Error ? e.message : e);
    return NextResponse.json([]);
  }
}
