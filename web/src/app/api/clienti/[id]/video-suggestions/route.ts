import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { haversineKm } from "@/lib/clienti-helpers";

interface VideoSuggestion {
  id: string;
  name: string;
  usp: string | null;
  actors: string[];
  neverUsed: boolean;
  usedBy: { id: string; name: string }[];
  cpl: number | null;
  spend: number;
  leads: number;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const limit = Math.max(1, Math.min(20, parseInt(req.nextUrl.searchParams.get("limit") || "5", 10) || 5));
  const ignoraRaggio = req.nextUrl.searchParams.get("ignoraRaggio") === "1";
  const ignoraUsp = req.nextUrl.searchParams.get("ignoraUsp") === "1";
  const escludiAttore = req.nextUrl.searchParams.get("escludiAttore") === "1";
  const includiGiaUsati = req.nextUrl.searchParams.get("includiGiaUsati") === "1";

  const { data: client } = await supabase
    .from("clients")
    .select("*, client_usps(usp_id)")
    .eq("id", id)
    .single();

  if (!client) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }

  const clientUspIds = (client.client_usps || []).map((r: any) => r.usp_id);
  if (!ignoraUsp && clientUspIds.length === 0) {
    return NextResponse.json({ suggestions: [], reason: "Il cliente non ha USP applicabili. Aggiungi USP nella scheda." });
  }

  const { data: candidateVideos, error: videosError } = await supabase
    .from("videos")
    .select(`
      id, name, storage_url,
      video_usps(usp_id, usps(id, label)),
      video_actors(actor_id, actors(id, name)),
      meta_campaign_links(client_id, fb_active, status, clients(id, name, latitude, longitude, raggio_km))
    `)
    .eq("status", "completed");

  if (videosError) {
    console.error("video-suggestions query error:", videosError);
    return NextResponse.json({ error: "Errore nel calcolo dei video suggeriti" }, { status: 500 });
  }

  let videos = candidateVideos || [];
  if (!ignoraUsp) {
    videos = videos.filter((v: any) => (v.video_usps || []).some((vu: any) => clientUspIds.includes(vu.usp_id)));
  }

  const myLat = client.latitude;
  const myLon = client.longitude;
  const myRad = client.raggio_km ?? 30;

  const conflictingActorIds = new Set<string>();
  if (escludiAttore && myLat != null && myLon != null) {
    for (const v of videos) {
      for (const l of v.meta_campaign_links || []) {
        if (l.client_id === id || !l.fb_active || l.status !== "linked") continue;
        const oc = l.clients as any;
        if (!oc || oc.latitude == null || oc.longitude == null) continue;
        const dist = haversineKm(myLat, myLon, oc.latitude, oc.longitude);
        if (dist <= myRad + (oc.raggio_km ?? 30)) {
          for (const a of v.video_actors || []) conflictingActorIds.add(a.actor_id);
        }
      }
    }
  }

  const eligible: VideoSuggestion[] = [];

  for (const v of videos) {
    const allLinks = (v.meta_campaign_links || []).filter((l: any) => l.status === "linked");
    const allOtherUsages = allLinks.filter((l: any) => l.client_id !== id);
    const activeOtherUsages = allOtherUsages.filter((l: any) => l.fb_active);
    const usedByCurrent = allLinks.some((l: any) => l.client_id === id);
    if (usedByCurrent && !includiGiaUsati) continue;

    if (escludiAttore && conflictingActorIds.size > 0) {
      const hasConflictingActor = (v.video_actors || []).some((a: any) => conflictingActorIds.has(a.actor_id));
      if (hasConflictingActor) continue;
    }

    if (!ignoraRaggio && activeOtherUsages.length > 0) {
      if (myLat == null || myLon == null) continue;
      let conflict = false;
      for (const u of activeOtherUsages) {
        const oc = u.clients as any;
        if (!oc || oc.latitude == null || oc.longitude == null) continue;
        const dist = haversineKm(myLat, myLon, oc.latitude, oc.longitude);
        const minDistForNoOverlap = myRad + (oc.raggio_km ?? 30);
        if (dist <= minDistForNoOverlap) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;
    }

    const usedByMap = new Map<string, { id: string; name: string }>();
    for (const u of allOtherUsages) {
      const uc = u.clients as any;
      if (uc) usedByMap.set(u.client_id, { id: u.client_id, name: uc.name });
    }

    eligible.push({
      id: v.id,
      name: v.name,
      usp: (v.video_usps || []).map((vu: any) => vu.usps?.label).filter(Boolean).join(", ") || null,
      actors: (v.video_actors || []).map((a: any) => a.actors?.name).filter(Boolean),
      neverUsed: allOtherUsages.length === 0,
      usedBy: Array.from(usedByMap.values()),
      cpl: null,
      spend: 0,
      leads: 0,
    });
  }

  // CPL medio per video: media dei CPL dei clienti che lo usano (non CPL globale,
  // per non favorire chi spende molto). Best-effort: se il token Meta manca, cpl resta null.
  const { data: tokenRow } = await supabase.from("app_settings").select("value").eq("key", "metaAccessToken").maybeSingle();
  const token = tokenRow?.value || process.env.META_ACCESS_TOKEN || null;

  if (token) {
    const otherClientIds = Array.from(new Set(eligible.flatMap((v) => v.usedBy.map((u) => u.id))));
    if (otherClientIds.length > 0) {
      const { data: otherClients } = await supabase
        .from("clients")
        .select("id, meta_ad_account_id, meta_campaign_links(fb_campaign_id, video_id, status)")
        .in("id", otherClientIds);

      const usageByVideo = new Map<string, { _cid: string; spend: number; leads: number }[]>();

      for (const oc of otherClients || []) {
        if (!oc.meta_ad_account_id) continue;
        const fields = "campaign_id,spend,actions";
        const url = `https://graph.facebook.com/v25.0/${oc.meta_ad_account_id}/insights?level=campaign&fields=${encodeURIComponent(fields)}&date_preset=maximum&limit=200&access_token=${encodeURIComponent(token)}`;
        try {
          const r = await fetch(url);
          const j: any = await r.json();
          if (!r.ok || j.error) continue;

          const linkByCampId = new Map<string, string>();
          for (const l of oc.meta_campaign_links || []) {
            if (l.status === "linked" && l.video_id) linkByCampId.set(l.fb_campaign_id, l.video_id);
          }

          for (const row of (j.data || []) as any[]) {
            const vid = linkByCampId.get(String(row.campaign_id));
            if (!vid) continue;
            const leadAction = Array.isArray(row.actions) ? row.actions.find((a: any) => a.action_type === "lead") : null;
            const spend = row.spend ? Number(row.spend) : 0;
            const leads = leadAction ? Number(leadAction.value) : 0;
            const list = usageByVideo.get(vid) || [];
            const lastForThisClient = list.find((x) => x._cid === oc.id);
            if (lastForThisClient) {
              lastForThisClient.spend += spend;
              lastForThisClient.leads += leads;
            } else {
              list.push({ _cid: oc.id, spend, leads });
            }
            usageByVideo.set(vid, list);
          }
        } catch {
          /* skip */
        }
      }

      for (const v of eligible) {
        const usages = usageByVideo.get(v.id) || [];
        const cpls = usages.map((u) => (u.leads > 0 ? u.spend / u.leads : null)).filter((x): x is number => x !== null);
        if (cpls.length > 0) {
          v.cpl = cpls.reduce((a, b) => a + b, 0) / cpls.length;
          v.spend = usages.reduce((s, u) => s + u.spend, 0);
          v.leads = usages.reduce((s, u) => s + u.leads, 0);
        }
      }
    }
  }

  eligible.sort((a, b) => {
    if (a.cpl == null && b.cpl == null) return a.name.localeCompare(b.name, "it");
    if (a.cpl == null) return 1;
    if (b.cpl == null) return -1;
    return a.cpl - b.cpl;
  });

  return NextResponse.json({ suggestions: eligible.slice(0, limit), totalEligible: eligible.length });
}
