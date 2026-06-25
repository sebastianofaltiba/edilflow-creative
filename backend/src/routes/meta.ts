import { Router, Request, Response } from "express";
import prisma from "../prisma.js";
import { createFingerprint, uploadToMinio, createVideo, getPresignedUrl } from "../services/VideoService.js";
import { findDuplicateVideo, computeAllSignatures } from "../services/VideoDeduplicationService.js";
import { getMetaToken } from "../services/SettingsService.js";
import { triggerAnalysis } from "./videos.js";

const router = Router();

const GRAPH_VERSION = "v25.0";

async function requireToken(res: Response): Promise<string | null> {
  const token = await getMetaToken();
  if (!token) {
    res.status(503).json({
      error: "Token Facebook non configurato. Vai in Impostazioni per aggiungerlo.",
    });
    return null;
  }
  return token;
}

function fbErrorMessage(json: any, status: number): string {
  return `Facebook: ${json?.error?.message || `Errore Graph API (${status})`}`;
}

/**
 * Cache in-memory degli /act_XXX/advideos per ridurre le chiamate Graph.
 * Le URL "source" sono signed con scadenza ~ore: 10 minuti di TTL sono safe.
 */
const ADVIDEOS_TTL_MS = 10 * 60 * 1000;
interface AdVideoInfo { source?: string | null; picture?: string | null; permalinkUrl?: string | null; title?: string | null; }
const advideosCache = new Map<string, { fetchedAt: number; byId: Map<string, AdVideoInfo> }>();

async function getAdvideosMap(adAccountId: string, token: string): Promise<Map<string, AdVideoInfo>> {
  const cached = advideosCache.get(adAccountId);
  if (cached && Date.now() - cached.fetchedAt < ADVIDEOS_TTL_MS) return cached.byId;

  const byId = new Map<string, AdVideoInfo>();
  const fields = "id,source,title,picture,permalink_url";
  let url: string | null = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}/advideos?fields=${encodeURIComponent(fields)}&limit=50&access_token=${encodeURIComponent(token)}`;

  while (url) {
    const res = await fetch(url);
    const json: any = await res.json();
    if (!res.ok || json.error) {
      console.warn("advideos fetch failed:", json?.error?.message || res.status);
      if (byId.size === 0) {
        const empty = new Map<string, AdVideoInfo>();
        advideosCache.set(adAccountId, { fetchedAt: Date.now(), byId: empty });
        return empty;
      }
      break;
    }
    for (const v of (json.data || []) as any[]) {
      byId.set(v.id, {
        source: v.source || null,
        picture: v.picture || null,
        permalinkUrl: v.permalink_url || null,
        title: v.title || null,
      });
    }
    url = json.paging?.next || null;
  }

  advideosCache.set(adAccountId, { fetchedAt: Date.now(), byId });
  return byId;
}

/**
 * GET /api/meta/adaccounts
 * Restituisce gli ad account accessibili con il token utente configurato in .env.
 *
 * Richiede:
 *   META_ACCESS_TOKEN  → User Access Token con permessi ads_read + business_management
 *
 * Quando il token mancherà, l'endpoint ritorna 503 con un messaggio chiaro,
 * gestito dal frontend (mostra "Integrazione non ancora configurata").
 */
router.get("/adaccounts", async (_req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;

  try {
    const fields = "id,name,account_status,business{id,name},currency,timezone_name";
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/me/adaccounts?fields=${encodeURIComponent(fields)}&limit=110&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();

    if (!fbRes.ok || json.error) {
      res.status(502).json({ error: fbErrorMessage(json, fbRes.status) });
      return;
    }

    // Ordine alfabetico per nome (case-insensitive, locale italiano)
    const accounts: any[] = json.data || [];
    accounts.sort((a, b) =>
      (a.name || "").localeCompare(b.name || "", "it", { sensitivity: "base" })
    );

    res.json(accounts);
  } catch (e) {
    console.error("Meta adaccounts error:", e);
    res.status(500).json({ error: "Errore nella chiamata a Facebook Graph API" });
  }
});

/**
 * GET /api/meta/adaccounts/:adAccountId/campaigns?since=YYYY-MM-DD&until=YYYY-MM-DD
 * Restituisce le campagne di un ad account con insights aggregati nel periodo.
 *
 * Risposta:
 *   { currency: "EUR", campaigns: [{ id, name, status, effective_status, dailyBudget, clicks, ctr, spend, leads }] }
 *
 * - dailyBudget e spend sono in unità di valuta (es. EUR), già divisi per 100
 * - leads = somma azioni di tipo "lead" (form contatto FB) nel periodo
 */
router.get("/adaccounts/:adAccountId/campaigns", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;

  const { adAccountId } = req.params;
  if (!/^act_\d+$/.test(adAccountId)) {
    res.status(400).json({ error: "Ad account ID non valido (atteso formato act_XXXX)" });
    return;
  }

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  const since = String(req.query.since || "");
  const until = String(req.query.until || "");
  if (!dateRegex.test(since) || !dateRegex.test(until)) {
    res.status(400).json({ error: "Parametri 'since' e 'until' devono essere YYYY-MM-DD" });
    return;
  }
  if (since > until) {
    res.status(400).json({ error: "'since' non può essere successivo a 'until'" });
    return;
  }

  try {
    const timeRange = JSON.stringify({ since, until });
    // Field expansion: in una sola chiamata prendiamo currency + lista campagne + insights per ognuna
    const fields = `currency,campaigns.limit(100){id,name,status,effective_status,daily_budget,insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      res.status(502).json({ error: fbErrorMessage(json, fbRes.status) });
      return;
    }

    const currency: string = json.currency || "EUR";
    const rawCampaigns: any[] = json.campaigns?.data || [];

    const campaigns = rawCampaigns.map(c => {
      const stats = c.insights?.data?.[0] || {};
      const leadAction = Array.isArray(stats.actions)
        ? stats.actions.find((a: any) => a.action_type === "lead")
        : null;
      return {
        id: c.id,
        name: c.name,
        status: c.status,
        effectiveStatus: c.effective_status,
        dailyBudget: c.daily_budget != null ? Number(c.daily_budget) / 100 : null,
        clicks: stats.clicks != null ? Number(stats.clicks) : 0,
        ctr: stats.ctr != null ? Number(stats.ctr) : 0,
        spend: stats.spend != null ? Number(stats.spend) : 0,
        leads: leadAction ? Number(leadAction.value) : 0,
      };
    });

    // Ordina: prima ATTIVE, poi per nome
    campaigns.sort((a, b) => {
      const aActive = a.status === "ACTIVE" ? 0 : 1;
      const bActive = b.status === "ACTIVE" ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      return (a.name || "").localeCompare(b.name || "", "it", { sensitivity: "base" });
    });

    // SYNC silenzioso MetaCampaignLink: per ogni campagna nuova crea record "pending".
    // Allega libraryStatus / libraryVideoId / libraryVideoName a ogni campagna nella risposta.
    const clients = await prisma.client.findMany({ where: { metaAdAccountId: adAccountId } });
    for (const client of clients) {
      const prefix = client.metaCampaignPrefix;
      const clientCampaigns = prefix ? campaigns.filter(c => c.name?.includes(prefix)) : campaigns;
      const fbCampaignIds = clientCampaigns.map(c => c.id);
      const existingLinks = await prisma.metaCampaignLink.findMany({
        where: { fbCampaignId: { in: fbCampaignIds } },
        select: { fbCampaignId: true, status: true, videoId: true, principalFbAdId: true, video: { select: { name: true } } },
      });
      const existingByCampaignId = new Map(existingLinks.map(l => [l.fbCampaignId, l]));
      const newCampaigns = clientCampaigns
        .filter(c => !existingByCampaignId.has(c.id) && /edilflow/i.test(c.name || ""));

      // Auto-link: cerca video in libreria il cui nome corrisponde al body della campagna
      const clientVideos = await prisma.metaCampaignLink.findMany({
        where: { clientId: client.id, status: "linked", videoId: { not: null } },
        select: { video: { select: { id: true, name: true } } },
      });
      const videoByBody = new Map<string, string>();
      for (const link of clientVideos) {
        if (link.video) videoByBody.set(link.video.name.trim().toLowerCase(), link.video.id);
      }

      for (const c of newCampaigns) {
        const parts = (c.name || "").split("|").map((s: string) => s.trim());
        const bodyName = parts[parts.length - 1]?.toLowerCase() || "";
        const matchedVideoId = videoByBody.get(bodyName);
        await prisma.metaCampaignLink.create({
          data: {
            fbCampaignId: c.id,
            fbCampaignName: c.name || "",
            clientId: client.id,
            status: matchedVideoId ? "linked" : "pending",
            videoId: matchedVideoId || null,
            decidedAt: matchedVideoId ? new Date() : null,
          },
        }).catch(() => {}); // skipDuplicates
      }
      // Aggiorna fbActive per tutte le campagne esistenti
      const fbActiveUpdates = campaigns.map(c => ({
        fbCampaignId: c.id,
        active: c.status === "ACTIVE",
      }));
      for (const upd of fbActiveUpdates) {
        if (existingByCampaignId.has(upd.fbCampaignId)) {
          await prisma.metaCampaignLink.update({
            where: { fbCampaignId: upd.fbCampaignId },
            data: { fbActive: upd.active },
          });
        }
      }
      // Ri-fetcha tutti i link (inclusi quelli appena creati/auto-linked)
      const allLinks = await prisma.metaCampaignLink.findMany({
        where: { fbCampaignId: { in: fbCampaignIds } },
        select: { fbCampaignId: true, status: true, videoId: true, principalFbAdId: true, video: { select: { name: true } } },
      });
      const allLinksByCampaignId = new Map(allLinks.map(l => [l.fbCampaignId, l]));
      for (const c of clientCampaigns) {
        const link = allLinksByCampaignId.get(c.id);
        (c as any).libraryStatus      = link?.status || "pending";
        (c as any).libraryVideoId     = link?.videoId || null;
        (c as any).libraryVideoName   = link?.video?.name || null;
        (c as any).principalFbAdId    = link?.principalFbAdId || null;
      }
    }

    const requestingClient = clients.length === 1 ? clients[0] : clients.find(c => c.id === req.query.clientId) || clients[0];
    const responseCampaigns = requestingClient?.metaCampaignPrefix ? campaigns.filter(c => c.name?.includes(requestingClient.metaCampaignPrefix!)) : campaigns;
    res.json({ currency, campaigns: responseCampaigns });
  } catch (e) {
    console.error("Meta campaigns error:", e);
    res.status(500).json({ error: "Errore nella chiamata a Facebook Graph API" });
  }
});

/**
 * Costruisce la lista di insight + helper map: prende il primo elemento di insights.data
 * (Graph restituisce sempre un array anche per single time_range).
 */
function extractStats(node: any) {
  const stats = node.insights?.data?.[0] || {};
  const leadAction = Array.isArray(stats.actions)
    ? stats.actions.find((a: any) => a.action_type === "lead")
    : null;
  return {
    clicks: stats.clicks != null ? Number(stats.clicks) : 0,
    ctr:    stats.ctr    != null ? Number(stats.ctr)    : 0,
    spend:  stats.spend  != null ? Number(stats.spend)  : 0,
    leads:  leadAction ? Number(leadAction.value) : 0,
  };
}

function parseDateRange(req: Request, res: Response): { since: string; until: string } | null {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  const since = String(req.query.since || "");
  const until = String(req.query.until || "");
  if (!dateRegex.test(since) || !dateRegex.test(until)) {
    res.status(400).json({ error: "Parametri 'since' e 'until' devono essere YYYY-MM-DD" });
    return null;
  }
  if (since > until) {
    res.status(400).json({ error: "'since' non può essere successivo a 'until'" });
    return null;
  }
  return { since, until };
}

/**
 * GET /api/meta/campaigns/:campaignId/adsets?since&until
 * Ad set di una campagna con insights nel periodo.
 */
router.get("/campaigns/:campaignId/adsets", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;

  const { campaignId } = req.params;
  if (!/^\d+$/.test(campaignId)) {
    res.status(400).json({ error: "Campaign ID non valido" });
    return;
  }
  const range = parseDateRange(req, res);
  if (!range) return;

  try {
    const timeRange = JSON.stringify(range);
    const fields = `adsets.limit(100){id,name,status,effective_status,daily_budget,lifetime_budget,insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${campaignId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      res.status(502).json({ error: fbErrorMessage(json, fbRes.status) });
      return;
    }

    const raw: any[] = json.adsets?.data || [];
    const adsets = raw.map(a => ({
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

    res.json({ adsets });
  } catch (e) {
    console.error("Meta adsets error:", e);
    res.status(500).json({ error: "Errore nel recupero ad set" });
  }
});

/**
 * GET /api/meta/adsets/:adsetId/ads?since&until
 * Ads (annunci) di un ad set con insights nel periodo.
 */
router.get("/adsets/:adsetId/ads", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;

  const { adsetId } = req.params;
  if (!/^\d+$/.test(adsetId)) {
    res.status(400).json({ error: "Adset ID non valido" });
    return;
  }
  const range = parseDateRange(req, res);
  if (!range) return;

  try {
    const timeRange = JSON.stringify(range);
    // creative.video_id e' spesso il Reel pubblicato (no source). Per i DCT/Dynamic
    // il video sorgente VERO sta in object_story_spec.video_data.video_id, quello
    // SI compare in /advideos con source MP4 riproducibile.
    // campaign_id sull'adset ci serve per popolare MetaAdLink.fbCampaignId
    const fields = `campaign_id,ads.limit(100){id,name,status,effective_status,creative{thumbnail_url,video_id,image_url,object_story_spec{video_data{video_id}},asset_feed_spec{videos}},insights.time_range(${timeRange}){clicks,ctr,spend,actions}}`;
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adsetId}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      res.status(502).json({ error: fbErrorMessage(json, fbRes.status) });
      return;
    }

    const raw: any[] = json.ads?.data || [];

    // Pre-carica le source MP4 da /act_XXX/advideos se l'ad account è noto.
    // Cache 10 min: una sola chiamata Graph aggiuntiva anche per molti ads.
    const adAccountId = String(req.query.adAccountId || "");
    const advideosMap = /^act_\d+$/.test(adAccountId)
      ? await getAdvideosMap(adAccountId, token)
      : new Map<string, AdVideoInfo>();

    const ads = raw.map(a => {
      // Priorita': object_story_spec.video_data.video_id (sorgente vero, ha source MP4)
      // Fallback: creative.video_id (spesso e' il Reel pubblicato, no source)
      const storyVideoId: string | null = a.creative?.object_story_spec?.video_data?.video_id || null;
      const creativeVideoId: string | null = a.creative?.video_id || null;
      const assetFeedVideoId: string | null = a.creative?.asset_feed_spec?.videos?.[0]?.video_id || null;
      const videoId = storyVideoId || creativeVideoId || assetFeedVideoId;

      // Cerca la source: prima sull'ID sorgente, poi sul creative video_id, poi sull'asset_feed_spec
      let advideoInfo = storyVideoId ? advideosMap.get(storyVideoId) : null;
      if (!advideoInfo && creativeVideoId) advideoInfo = advideosMap.get(creativeVideoId);
      if (!advideoInfo && assetFeedVideoId) advideoInfo = advideosMap.get(assetFeedVideoId);

      return {
        id: a.id,
        name: a.name,
        status: a.status,
        effectiveStatus: a.effective_status,
        thumbnailUrl: a.creative?.thumbnail_url || a.creative?.image_url || null,
        videoId,
        sourceUrl: advideoInfo?.source || null,
        permalinkUrl: advideoInfo?.permalinkUrl || null,
        ...extractStats(a),
      };
    });
    ads.sort((x, y) => {
      const ax = x.status === "ACTIVE" ? 0 : 1;
      const ay = y.status === "ACTIVE" ? 0 : 1;
      if (ax !== ay) return ax - ay;
      return (x.name || "").localeCompare(y.name || "", "it", { sensitivity: "base" });
    });

    // TRACKING puro MetaAdLink: ci salviamo solo gli ID (fbAdId, fbAdsetId, fbCampaignId)
    // per poter aggregare le KPI per video in futuro. La decisione utente vive su
    // MetaCampaignLink (gestita dall'endpoint /campaigns).
    const fbCampaignId: string | undefined = json.campaign_id;
    if (/^act_\d+$/.test(adAccountId) && fbCampaignId) {
      const client = await prisma.client.findFirst({ where: { metaAdAccountId: adAccountId } });
      if (client) {
        const toUpsert = ads.map(a => ({
          fbAdId: a.id,
          fbAdName: a.name || "",
          fbAdsetId: adsetId,
          fbCampaignId,
          clientId: client.id,
        }));
        if (toUpsert.length) {
          await prisma.metaAdLink.createMany({ data: toUpsert, skipDuplicates: true });
        }
      }
    }

    res.json({ ads });
  } catch (e) {
    console.error("Meta ads error:", e);
    res.status(500).json({ error: "Errore nel recupero ads" });
  }
});

/**
 * GET /api/meta/videos/:videoId/source
 * Restituisce la URL diretta MP4 del video (link temporaneo firmato da Facebook).
 * Usato dal frontend per riprodurre il video nell'anteprima ad.
 */
router.get("/videos/:videoId/source", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;
  const { videoId } = req.params;
  if (!/^\d+$/.test(videoId)) {
    res.status(400).json({ error: "Video ID non valido" });
    return;
  }

  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${videoId}?fields=source,picture,permalink_url,embed_html,embeddable&access_token=${encodeURIComponent(token)}`;
    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      res.status(502).json({ error: fbErrorMessage(json, fbRes.status) });
      return;
    }

    // Per i Reel/alcuni video Ads FB non espone "source" MP4 diretto,
    // ma fornisce embed_html con un iframe del player plugins/video.php.
    let embedSrc: string | null = null;
    if (typeof json.embed_html === "string") {
      const match = json.embed_html.match(/src="([^"]+)"/);
      if (match) embedSrc = match[1].replace(/&amp;/g, "&");
    }

    const permalinkUrl: string | null = json.permalink_url || null;
    const isReel = !!permalinkUrl && permalinkUrl.startsWith("/reel/");

    // Fallback: se source e' null E l'utente ha passato adAccountId,
    // proviamo a recuperarla via /act_XXX/advideos (lì FB la espone per i creative).
    let source: string | null = json.source || null;
    const adAccountId = String(req.query.adAccountId || "");
    if (!source && /^act_\d+$/.test(adAccountId)) {
      const advideosMap = await getAdvideosMap(adAccountId, token);
      const info = advideosMap.get(videoId);
      if (info?.source) source = info.source;
    }

    res.json({
      source,
      picture: json.picture || null,
      permalinkUrl,
      embedSrc: isReel ? null : embedSrc,
      isReel,
      embeddable: json.embeddable !== false,
    });
  } catch (e) {
    console.error("Meta video source error:", e);
    res.status(500).json({ error: "Errore nel recupero del video" });
  }
});

/**
 * Scarica un MP4 da FB CDN (signed URL temporanea) e lo restituisce come Buffer.
 */
async function downloadVideoBuffer(url: string): Promise<Buffer> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download MP4 fallito: HTTP ${resp.status}`);
  const ab = await resp.arrayBuffer();
  return Buffer.from(ab);
}

/**
 * POST /api/meta/campaign-link/:fbCampaignId/link-by-fb-video
 * Body: { fbVideoId, principalFbAdId, skipDedup?, forceImport? }
 *
 * Sincronizza la campagna con un Video di libreria. Pipeline:
 *   0) match istantaneo per Video.metaFbVideoId (video gia' importato in passato)
 *   1) scarica MP4 da /advideos
 *   2) deduplicazione 3-layer (fingerprint -> audio -> face):
 *      - confidence ALTA (>= 0.85): linka automaticamente
 *      - confidence MEDIA (0.60 - 0.85): risponde 409 con suggerimento per chiedere conferma all'utente
 *      - confidence BASSA / no match: import nuovo + Gemini in background
 *   3) skipDedup=true: salta tutta la deduplicazione (es. utente ha gia' rifiutato il suggerimento)
 */
router.post("/campaign-link/:fbCampaignId/link-by-fb-video", async (req: Request, res: Response): Promise<void> => {
  const { fbCampaignId } = req.params;
  if (!/^\d+$/.test(fbCampaignId)) {
    res.status(400).json({ error: "fbCampaignId non valido" });
    return;
  }
  const { fbVideoId, principalFbAdId, skipDedup } = req.body || {};
  if (!fbVideoId || !principalFbAdId) {
    res.status(400).json({ error: "fbVideoId e principalFbAdId richiesti" });
    return;
  }

  try {
    const link = await prisma.metaCampaignLink.findUnique({
      where: { fbCampaignId },
      include: { client: true },
    });
    if (!link) {
      res.status(404).json({ error: "Campagna non ancora sincronizzata col DB (riapri la scheda cliente)" });
      return;
    }

    // STEP 0: match istantaneo per metaFbVideoId
    let video = await prisma.video.findUnique({ where: { metaFbVideoId: String(fbVideoId) } });
    let matchSource: "metaFbVideoId" | "fingerprint" | "audioFingerprint" | "faceSignature" | "import" = "metaFbVideoId";

    if (!video) {
      // STEP 1: serve scaricare MP4 per fare deduplica robusta o import
      const token = await getMetaToken();
      const adAccountId = link.client.metaAdAccountId;
      if (!token || !adAccountId) {
        res.status(503).json({ error: "Configurazione Facebook mancante (token o ad account)" });
        return;
      }
      const advideosMap = await getAdvideosMap(adAccountId, token);
      const info = advideosMap.get(String(fbVideoId));
      const sourceUrl = info?.source || null;
      if (!sourceUrl) {
        res.status(404).json({
          error: "Video non disponibile in /advideos (potrebbe essere un Reel sponsorizzato non scaricabile via API).",
        });
        return;
      }
      let buf: Buffer;
      try { buf = await downloadVideoBuffer(sourceUrl); }
      catch (e) {
        res.status(502).json({ error: `Download da Facebook fallito: ${e instanceof Error ? e.message : "errore"}` });
        return;
      }

      const byteFingerprint = createFingerprint(buf);

      // STEP 2: deduplicazione (saltabile). REGOLA: qualsiasi match -> chiedi sempre
      // conferma all'utente con un modal di confronto video lato-a-lato. Niente auto-link.
      if (!skipDedup) {
        const dup = await findDuplicateVideo(byteFingerprint, buf);
        if (dup) {
          const suggested = await prisma.video.findUnique({ where: { id: dup.videoId } });
          let suggestedVideoUrl: string | null = null;
          if (suggested) {
            try { suggestedVideoUrl = await getPresignedUrl(suggested.storageUrl); } catch (_) {}
          }
          res.status(409).json({
            needsConfirmation: true,
            suggestedVideoId: dup.videoId,
            suggestedVideoName: dup.videoName,
            suggestedVideoUrl,                // presigned URL libreria (per player nel modal)
            fbVideoSourceUrl: sourceUrl,      // FB CDN URL (per player nel modal)
            source: dup.source,
            confidence: dup.confidence,
            message: `Sembra duplicato di "${dup.videoName}".`,
          });
          return;
        }
      }

      // STEP 3: import nuovo (se nessun match O skipDedup=true)
      if (!video) {
        const principalAdRecord = await prisma.metaAdLink.findUnique({
          where: { fbAdId: String(principalFbAdId) },
        });
        const defaultName = principalAdRecord?.fbAdName || `FB Ad ${principalFbAdId}`;
        const storageUrl = await uploadToMinio(`${defaultName}.mp4`, buf);
        const sigs = await computeAllSignatures(buf);
        const newVideo = await createVideo({ name: defaultName, fingerprint: byteFingerprint, storageUrl });
        video = await prisma.video.update({
          where: { id: newVideo.id },
          data: {
            metaFbVideoId: String(fbVideoId),
            audioFingerprint: sigs.audioFingerprint,
            audioFingerprintTail: sigs.audioFingerprintTail,
            faceSignature: sigs.faceSignature,
            faceSignatures: sigs.faceSignatures.length > 0 ? sigs.faceSignatures : undefined,
            faceCount: sigs.faceCount,
            ...(sigs.durationSec > 0 ? { duration: sigs.durationSec } : {}),
          },
        });
        triggerAnalysis(video.id, storageUrl).catch(err => {
          console.error(`Gemini analysis trigger failed for ${video!.id}:`, err);
        });
        matchSource = "import";
      }
    }

    const updated = await prisma.metaCampaignLink.update({
      where: { fbCampaignId },
      data: {
        status: "linked",
        videoId: video!.id,
        principalFbAdId: String(principalFbAdId),
        decidedAt: new Date(),
      },
    });

    res.json({
      fbCampaignId: updated.fbCampaignId,
      status: updated.status,
      videoId: updated.videoId,
      videoName: video!.name,
      principalFbAdId: updated.principalFbAdId,
      matchSource,
      isNewImport: matchSource === "import",
    });
  } catch (e) {
    console.error("Link campaign error:", e);
    res.status(500).json({ error: "Errore sincronizzazione campagna" });
  }
});

/**
 * POST /api/meta/campaign-link/:fbCampaignId/link-with-video
 * Body: { videoId, principalFbAdId, fbVideoId? }
 * Linka la campagna direttamente a un Video gia' esistente (es. dopo conferma
 * utente sul dialog "sembra duplicato"). Aggiorna anche metaFbVideoId del Video
 * cosi' i sync futuri saranno istantanei.
 */
router.post("/campaign-link/:fbCampaignId/link-with-video", async (req: Request, res: Response): Promise<void> => {
  const { fbCampaignId } = req.params;
  const { videoId, principalFbAdId, fbVideoId } = req.body || {};
  if (!/^\d+$/.test(fbCampaignId)) {
    res.status(400).json({ error: "fbCampaignId non valido" });
    return;
  }
  if (!videoId || !principalFbAdId) {
    res.status(400).json({ error: "videoId e principalFbAdId richiesti" });
    return;
  }
  try {
    const video = await prisma.video.findUnique({ where: { id: String(videoId) } });
    if (!video) { res.status(404).json({ error: "Video non trovato in libreria" }); return; }
    const link = await prisma.metaCampaignLink.findUnique({ where: { fbCampaignId } });
    if (!link) { res.status(404).json({ error: "Campagna non sincronizzata col DB" }); return; }

    // Aggiorna metaFbVideoId del video per match futuri istantanei (se non gia' settato e fbVideoId fornito)
    if (fbVideoId && !video.metaFbVideoId) {
      await prisma.video.update({ where: { id: video.id }, data: { metaFbVideoId: String(fbVideoId) } });
    }
    const updated = await prisma.metaCampaignLink.update({
      where: { fbCampaignId },
      data: {
        status: "linked",
        videoId: video.id,
        principalFbAdId: String(principalFbAdId),
        decidedAt: new Date(),
      },
    });
    res.json({
      fbCampaignId: updated.fbCampaignId,
      status: updated.status,
      videoId: updated.videoId,
      videoName: video.name,
      principalFbAdId: updated.principalFbAdId,
      matchSource: "manualConfirm",
      isNewImport: false,
    });
  } catch (e) {
    console.error("Link with video error:", e);
    res.status(500).json({ error: "Errore sincronizzazione campagna" });
  }
});

/**
 * PATCH /api/meta/campaign-link/:fbCampaignId
 * Body: { status: "pending" | "ignored" }   (linked si ottiene via /link-by-fb-video)
 * Cambia lo stato della decisione utente sulla campagna FB.
 */
router.patch("/campaign-link/:fbCampaignId", async (req: Request, res: Response): Promise<void> => {
  const { fbCampaignId } = req.params;
  if (!/^\d+$/.test(fbCampaignId)) {
    res.status(400).json({ error: "fbCampaignId non valido" });
    return;
  }
  const { status } = req.body || {};
  if (status !== "pending" && status !== "ignored") {
    res.status(400).json({ error: "status ammessi in questo endpoint: 'pending' | 'ignored'" });
    return;
  }

  try {
    const existing = await prisma.metaCampaignLink.findUnique({ where: { fbCampaignId } });
    if (!existing) {
      res.status(404).json({ error: "Campagna non sincronizzata (apri prima la scheda cliente)" });
      return;
    }
    const updated = await prisma.metaCampaignLink.update({
      where: { fbCampaignId },
      data: {
        status,
        decidedAt: status === "pending" ? null : new Date(),
        // Riprendendo (pending) azzeriamo eventuale collegamento precedente
        ...(status === "pending" ? { videoId: null, principalFbAdId: null } : {}),
      },
    });
    res.json({
      fbCampaignId: updated.fbCampaignId,
      status: updated.status,
      videoId: updated.videoId,
      decidedAt: updated.decidedAt,
    });
  } catch (e) {
    console.error("PATCH campaign-link error:", e);
    res.status(500).json({ error: "Errore aggiornamento stato campagna" });
  }
});

/**
 * Cache insights aggregati per ad account (livello campagna).
 * Le metriche FB sono "current" ma cambiano lentamente — 5 min e' un buon trade-off.
 */
const INSIGHTS_TTL_MS = 5 * 60 * 1000;
interface CampaignInsights {
  spend: number;
  clicks: number;
  impressions: number;
  ctr: number;
  leads: number;
}
const insightsCache = new Map<string, { fetchedAt: number; byCampaignId: Map<string, CampaignInsights> }>();

async function getInsightsForAccount(adAccountId: string, since: string, until: string, token: string): Promise<Map<string, CampaignInsights>> {
  const cacheKey = `${adAccountId}:${since}:${until}`;
  const cached = insightsCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < INSIGHTS_TTL_MS) return cached.byCampaignId;

  const timeRange = JSON.stringify({ since, until });
  const fields = "campaign_id,spend,clicks,impressions,ctr,actions";
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}/insights?level=campaign&fields=${encodeURIComponent(fields)}&time_range=${encodeURIComponent(timeRange)}&limit=200&access_token=${encodeURIComponent(token)}`;

  const result = new Map<string, CampaignInsights>();
  try {
    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      console.warn(`Insights fetch failed for ${adAccountId}:`, json?.error?.message || fbRes.status);
      insightsCache.set(cacheKey, { fetchedAt: Date.now(), byCampaignId: result });
      return result;
    }
    for (const row of (json.data || []) as any[]) {
      const leadAction = Array.isArray(row.actions)
        ? row.actions.find((a: any) => a.action_type === "lead")
        : null;
      result.set(String(row.campaign_id), {
        spend:       row.spend       != null ? Number(row.spend)       : 0,
        clicks:      row.clicks      != null ? Number(row.clicks)      : 0,
        impressions: row.impressions != null ? Number(row.impressions) : 0,
        ctr:         row.ctr         != null ? Number(row.ctr)         : 0,
        leads:       leadAction      != null ? Number(leadAction.value): 0,
      });
    }
  } catch (e) {
    console.warn(`Insights fetch exception for ${adAccountId}:`, e instanceof Error ? e.message : e);
  }
  insightsCache.set(cacheKey, { fetchedAt: Date.now(), byCampaignId: result });
  return result;
}

/**
 * GET /api/meta/videos-kpis?since&until
 *
 * Aggrega le KPI Meta Ads di tutti i Video con almeno una campagna linkata
 * (MetaCampaignLink.status='linked'). Stessi 5 indicatori delle campagne:
 *   spend, clicks, impressions/ctr, leads, cpl.
 *
 * Risposta: { [videoId]: { spend, clicks, impressions, ctr, leads, cpl,
 *   campaignCount, clientCount, clients: [{ id, nome, spend, clicks, ctr, leads, cpl, campaignCount }] } }
 *
 * Performance: 1 sola chiamata Graph /insights per ad account (cache 5 min lato server).
 */
router.get("/videos-kpis", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;

  const range = parseDateRange(req, res);
  if (!range) return;

  try {
    // Trova tutti i link "linked" insieme al client (per metaAdAccountId) e nome video
    const links = await prisma.metaCampaignLink.findMany({
      where: { status: "linked", videoId: { not: null } },
      include: {
        client: { select: { id: true, name: true, metaAdAccountId: true } },
      },
    });
    if (links.length === 0) { res.json({}); return; }

    // Raggruppa per adAccountId per minimizzare chiamate FB
    const accountIds = Array.from(new Set(
      links.map(l => l.client.metaAdAccountId).filter((x): x is string => !!x)
    ));

    // Fetch parallelo degli insights per ogni ad account (cacheato 5 min)
    const insightsByAccount = new Map<string, Map<string, CampaignInsights>>();
    await Promise.all(accountIds.map(async (acc) => {
      const m = await getInsightsForAccount(acc, range.since, range.until, token);
      insightsByAccount.set(acc, m);
    }));

    // Aggregazione: per ogni (videoId, clientId) somma insights delle sue campagne
    interface ClientAgg {
      id: string; nome: string;
      spend: number; clicks: number; impressions: number; leads: number;
      campaignCount: number;
    }
    interface VideoAgg {
      spend: number; clicks: number; impressions: number; leads: number;
      campaignCount: number;
      clientsMap: Map<string, ClientAgg>;
    }
    const byVideo = new Map<string, VideoAgg>();

    for (const link of links) {
      const accId = link.client.metaAdAccountId;
      if (!accId || !link.videoId) continue;
      const insMap = insightsByAccount.get(accId);
      const ins = insMap?.get(link.fbCampaignId);
      if (!ins) {
        // La campagna è linked ma non ha insights nel periodo (es. fuori da quando era attiva).
        // Contiamo comunque la campagna nel count, ma con zero KPI.
      }
      const spend  = ins?.spend  ?? 0;
      const clicks = ins?.clicks ?? 0;
      const imps   = ins?.impressions ?? 0;
      const leads  = ins?.leads  ?? 0;

      const v = byVideo.get(link.videoId) || {
        spend: 0, clicks: 0, impressions: 0, leads: 0,
        campaignCount: 0,
        clientsMap: new Map(),
      };
      v.spend       += spend;
      v.clicks      += clicks;
      v.impressions += imps;
      v.leads       += leads;
      v.campaignCount += 1;

      const c = v.clientsMap.get(link.clientId) || {
        id: link.clientId, nome: link.client.name,
        spend: 0, clicks: 0, impressions: 0, leads: 0,
        campaignCount: 0,
      };
      c.spend       += spend;
      c.clicks      += clicks;
      c.impressions += imps;
      c.leads       += leads;
      c.campaignCount += 1;
      v.clientsMap.set(link.clientId, c);

      byVideo.set(link.videoId, v);
    }

    // Serializza con CTR/CPL calcolati
    const out: Record<string, any> = {};
    for (const [videoId, v] of byVideo.entries()) {
      const ctr = v.impressions > 0 ? (v.clicks / v.impressions) * 100 : 0;
      const cpl = v.leads > 0 ? v.spend / v.leads : null;
      const clients = Array.from(v.clientsMap.values())
        .map(c => ({
          id: c.id, nome: c.nome,
          spend: c.spend, clicks: c.clicks, impressions: c.impressions, leads: c.leads,
          ctr: c.impressions > 0 ? (c.clicks / c.impressions) * 100 : 0,
          cpl: c.leads > 0 ? c.spend / c.leads : null,
          campaignCount: c.campaignCount,
        }))
        .sort((a, b) => b.spend - a.spend);
      out[videoId] = {
        spend: v.spend, clicks: v.clicks, impressions: v.impressions, leads: v.leads,
        ctr, cpl,
        campaignCount: v.campaignCount,
        clientCount: clients.length,
        clients,
      };
    }
    res.json(out);
  } catch (e) {
    console.error("videos-kpis error:", e);
    res.status(500).json({ error: "Errore aggregazione KPI video" });
  }
});

/**
 * GET /api/meta/clienti-kpis?since&until
 *
 * Aggrega le KPI Meta Ads PER CLIENTE: somma spend/clicks/impressions/leads
 * di tutte le campagne linkate del cliente nel periodo, indipendentemente
 * dal video. Riusa la stessa cache insights di /videos-kpis.
 *
 * Risposta: { [clientId]: { spend, clicks, impressions, ctr, leads, cpl,
 *   campaignCount, videoCount, videos: [{ id, name, spend, leads, cpl }] } }
 */
router.get("/clienti-kpis", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;
  const range = parseDateRange(req, res);
  if (!range) return;

  try {
    const links = await prisma.metaCampaignLink.findMany({
      where: { status: { not: "ignored" } },
      include: {
        client: { select: { id: true, name: true, metaAdAccountId: true } },
        video:  { select: { id: true, name: true } },
      },
    });
    if (links.length === 0) { res.json({}); return; }

    const accountIds = Array.from(new Set(
      links.map(l => l.client.metaAdAccountId).filter((x): x is string => !!x)
    ));
    const insightsByAccount = new Map<string, Map<string, CampaignInsights>>();
    await Promise.all(accountIds.map(async (acc) => {
      const m = await getInsightsForAccount(acc, range.since, range.until, token);
      insightsByAccount.set(acc, m);
    }));

    interface VideoAgg {
      id: string; name: string;
      spend: number; clicks: number; impressions: number; leads: number;
    }
    interface ClienteAgg {
      spend: number; clicks: number; impressions: number; leads: number;
      campaignCount: number;
      videosMap: Map<string, VideoAgg>;
    }
    const byCliente = new Map<string, ClienteAgg>();

    for (const link of links) {
      const accId = link.client.metaAdAccountId;
      if (!accId) continue;
      const ins = insightsByAccount.get(accId)?.get(link.fbCampaignId);
      const spend = ins?.spend ?? 0;
      const clicks = ins?.clicks ?? 0;
      const imps   = ins?.impressions ?? 0;
      const leads  = ins?.leads ?? 0;

      const c = byCliente.get(link.clientId) || {
        spend: 0, clicks: 0, impressions: 0, leads: 0,
        campaignCount: 0,
        videosMap: new Map(),
      };
      c.spend += spend; c.clicks += clicks; c.impressions += imps; c.leads += leads;
      c.campaignCount += 1;

      if (link.videoId && link.video) {
        const v = c.videosMap.get(link.videoId) || {
          id: link.video.id, name: link.video.name,
          spend: 0, clicks: 0, impressions: 0, leads: 0,
        };
        v.spend += spend; v.clicks += clicks; v.impressions += imps; v.leads += leads;
        c.videosMap.set(link.videoId, v);
      }
      byCliente.set(link.clientId, c);
    }

    const out: Record<string, any> = {};
    for (const [clientId, c] of byCliente.entries()) {
      const ctr = c.impressions > 0 ? (c.clicks / c.impressions) * 100 : 0;
      const cpl = c.leads > 0 ? c.spend / c.leads : null;
      const videos = Array.from(c.videosMap.values())
        .map(v => ({
          ...v,
          cpl: v.leads > 0 ? v.spend / v.leads : null,
        }))
        .sort((a, b) => b.spend - a.spend);
      out[clientId] = {
        spend: c.spend, clicks: c.clicks, impressions: c.impressions, leads: c.leads,
        ctr, cpl,
        campaignCount: c.campaignCount,
        videoCount: videos.length,
        videos,
      };
    }
    res.json(out);
  } catch (e) {
    console.error("clienti-kpis error:", e);
    res.status(500).json({ error: "Errore aggregazione KPI clienti" });
  }
});

/**
 * GET /api/meta/clienti/:clientId/kpis-timeseries?since&until
 *
 * Restituisce KPI giornaliere del cliente nel periodo (per il grafico):
 *   [{ date: "2026-05-01", spend, clicks, leads, cpl }, ...]
 *
 * Filtra solo le campagne linkate. Una sola chiamata FB con time_increment=1.
 */
router.get("/clienti/:clientId/kpis-timeseries", async (req: Request, res: Response): Promise<void> => {
  const token = await requireToken(res);
  if (!token) return;
  const range = parseDateRange(req, res);
  if (!range) return;

  const { clientId } = req.params;
  try {
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: {
        metaCampaignLinks: { where: { status: "linked" }, select: { fbCampaignId: true } },
      },
    });
    if (!client) { res.status(404).json({ error: "Cliente non trovato" }); return; }
    const adAccountId = client.metaAdAccountId;
    if (!adAccountId) { res.json([]); return; }
    const linkedCampIds = new Set(client.metaCampaignLinks.map(l => l.fbCampaignId));
    if (linkedCampIds.size === 0) { res.json([]); return; }

    const timeRange = JSON.stringify(range);
    const fields = "campaign_id,date_start,spend,clicks,impressions,actions";
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${adAccountId}/insights?level=campaign&time_increment=1&fields=${encodeURIComponent(fields)}&time_range=${encodeURIComponent(timeRange)}&limit=500&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();
    if (!fbRes.ok || json.error) {
      res.status(502).json({ error: fbErrorMessage(json, fbRes.status) });
      return;
    }

    // Aggrega per giorno SOLO le campagne linkate
    const byDate = new Map<string, { spend: number; clicks: number; impressions: number; leads: number }>();
    for (const row of (json.data || []) as any[]) {
      if (!linkedCampIds.has(String(row.campaign_id))) continue;
      const date = String(row.date_start);
      const leadAction = Array.isArray(row.actions) ? row.actions.find((a: any) => a.action_type === "lead") : null;
      const cur = byDate.get(date) || { spend: 0, clicks: 0, impressions: 0, leads: 0 };
      cur.spend  += row.spend  != null ? Number(row.spend)  : 0;
      cur.clicks += row.clicks != null ? Number(row.clicks) : 0;
      cur.impressions += row.impressions != null ? Number(row.impressions) : 0;
      cur.leads  += leadAction ? Number(leadAction.value) : 0;
      byDate.set(date, cur);
    }

    const series = Array.from(byDate.entries())
      .map(([date, v]) => ({
        date,
        spend: v.spend, clicks: v.clicks, impressions: v.impressions, leads: v.leads,
        cpl: v.leads > 0 ? v.spend / v.leads : null,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    res.json(series);
  } catch (e) {
    console.error("kpis-timeseries error:", e);
    res.status(500).json({ error: "Errore nel calcolo delle KPI giornaliere" });
  }
});

export default router;
