import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { requireMetaToken, fbErrorMessage, getAdvideosMap, GRAPH_VERSION } from "@/lib/meta-helpers";

export async function GET(req: NextRequest, { params }: { params: Promise<{ videoId: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;

  const tokenOrError = await requireMetaToken(ctx.supabase);
  if (tokenOrError instanceof NextResponse) return tokenOrError;
  const token = tokenOrError;

  const { videoId } = await params;
  if (!/^\d+$/.test(videoId)) {
    return NextResponse.json({ error: "Video ID non valido" }, { status: 400 });
  }

  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${videoId}?fields=source,picture,permalink_url,embed_html,embeddable&access_token=${encodeURIComponent(token)}`;
    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      return NextResponse.json({ error: fbErrorMessage(json, fbRes.status) }, { status: 502 });
    }

    let embedSrc: string | null = null;
    if (typeof json.embed_html === "string") {
      const match = json.embed_html.match(/src="([^"]+)"/);
      if (match) embedSrc = match[1].replace(/&amp;/g, "&");
    }

    const permalinkUrl: string | null = json.permalink_url || null;
    const isReel = !!permalinkUrl && permalinkUrl.startsWith("/reel/");

    let source: string | null = json.source || null;
    const adAccountId = req.nextUrl.searchParams.get("adAccountId") || "";
    if (!source && /^act_\d+$/.test(adAccountId)) {
      const advideosMap = await getAdvideosMap(adAccountId, token);
      const info = advideosMap.get(videoId);
      if (info?.source) source = info.source;
    }

    return NextResponse.json({
      source,
      picture: json.picture || null,
      permalinkUrl,
      embedSrc: isReel ? null : embedSrc,
      isReel,
      embeddable: json.embeddable !== false,
    });
  } catch (e) {
    console.error("Meta video source error:", e);
    return NextResponse.json({ error: "Errore nel recupero del video" }, { status: 500 });
  }
}
