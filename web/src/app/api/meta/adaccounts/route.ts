import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const tokenOrError = await requireMetaToken(ctx.supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  try {
    const fields = "id,name,account_status,business{id,name},currency,timezone_name";
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/me/adaccounts?fields=${encodeURIComponent(fields)}&limit=110&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    const accounts: any[] = json.data || [];
    accounts.sort((a, b) => (a.name || "").localeCompare(b.name || "", "it", { sensitivity: "base" }));

    return NextResponse.json(accounts);
  } catch (e) {
    console.error("Meta adaccounts error:", e);
    return NextResponse.json({ error: "Errore nella chiamata a Facebook Graph API" }, { status: 500 });
  }
}
