import { NextRequest, NextResponse } from "next/server";
import { requireAuth, requireRole } from "@/lib/api-auth";

async function getSetting(supabase: any, key: string): Promise<string | null> {
  const { data } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin"]);
  if (roleError) return roleError;

  const token = (await getSetting(ctx.supabase, "metaAccessToken")) || process.env.META_ACCESS_TOKEN || null;
  if (!token) {
    return NextResponse.json({ configured: false, last4: null, source: null });
  }

  const fromEnv = !!process.env.META_ACCESS_TOKEN;
  return NextResponse.json({
    configured: true,
    last4: token.slice(-4),
    source: fromEnv && token === process.env.META_ACCESS_TOKEN ? "env" : "db",
  });
}

export async function PUT(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin"]);
  if (roleError) return roleError;

  const body = await req.json();
  const token = String(body?.token || "").trim();
  if (!token) {
    return NextResponse.json({ error: "Token vuoto" }, { status: 400 });
  }
  if (token.length < 20) {
    return NextResponse.json({ error: "Token troppo corto, sembra non valido" }, { status: 400 });
  }

  let fbJson: any;
  try {
    const r = await fetch(`https://graph.facebook.com/v25.0/me?access_token=${encodeURIComponent(token)}`);
    fbJson = await r.json();
    if (!r.ok || fbJson.error) {
      const msg = fbJson?.error?.message || `HTTP ${r.status}`;
      return NextResponse.json({ error: `Token non valido: ${msg}` }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "Impossibile validare il token con Facebook" }, { status: 502 });
  }

  const { error } = await ctx.supabase
    .from("app_settings")
    .upsert({ key: "metaAccessToken", value: token, updated_at: new Date().toISOString() });

  if (error) {
    console.error("PUT meta-token error:", error);
    return NextResponse.json({ error: "Errore salvataggio token" }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    configured: true,
    last4: token.slice(-4),
    validatedAs: { id: fbJson.id, name: fbJson.name },
  });
}

export async function DELETE() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const roleError = requireRole(ctx.profile, ["owner", "admin"]);
  if (roleError) return roleError;

  const { error } = await ctx.supabase.from("app_settings").delete().eq("key", "metaAccessToken");
  if (error) {
    console.error("DELETE meta-token error:", error);
    return NextResponse.json({ error: "Errore reset token" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
