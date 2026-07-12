import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, extractStats, parseDateRange, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ campaignId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const tokenOrError = await requireMetaToken(ctx.supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const { campaignId } = await params;
  if (!/^\d+$/.test(campaignId)) {
    return NextResponse.json({ error: "Campaign ID non valido" }, { status: 400 });
  }

  const range = parseDateRange(req);
  if (range instanceof NextResponse) return range;

  try {
    const timeRange = JSON.stringify(range);
    const fields = `adsets.limit(100){id,name,status,effective_status,daily_budget,lifetime_budget,insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${campaignId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const raw: any[] = json.adsets?.data || [];
    const adsets = raw.map((a) => ({
      id: a.id,
      name: a.name,
      status: a.status,
      effectiveStatus: a.effective_status,
      dailyBudget: a.daily_budget != null ? Number(a.daily_budget) / 100 : null,
      ...extractStats(a),
    }));
    adsets.sort((x, y) => {
      const ax = x.status === "ACTIVE" ? 0 : 1;
      const ay = y.status === "ACTIVE" ? 0 : 1;
      if (ax !== ay) return ax - ay;
      return (x.name || "").localeCompare(y.name || "", "it", { sensitivity: "base" });
    });

    return NextResponse.json({ adsets });
  } catch (e) {
    console.error("Meta adsets error:", e);
    return NextResponse.json({ error: "Errore nel recupero ad set" }, { status: 500 });
  }
}
