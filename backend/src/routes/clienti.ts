import { Router, Request, Response } from "express";
import prisma from "../prisma.js";
import { getMetaToken } from "../services/SettingsService.js";

const router = Router();

/**
 * Geocoding via Nominatim (OpenStreetMap, gratuito, no API key).
 * Restituisce { lat, lon } o null. Best-effort: in caso di errore o no risultati,
 * non blocca il salvataggio del cliente.
 *
 * Limite di cortesia Nominatim: max 1 req/sec, serve User-Agent identificativo.
 */
async function geocodeAddress(address: string): Promise<{ lat: number; lon: number } | null> {
  if (!address || !address.trim()) return null;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=it&q=${encodeURIComponent(address.trim())}`;
    const resp = await fetch(url, { headers: { "User-Agent": "EdilFlow/1.0" } });
    if (!resp.ok) return null;
    const data: any = await resp.json();
    if (!Array.isArray(data) || data.length === 0) return null;
    const lat = parseFloat(data[0].lat);
    const lon = parseFloat(data[0].lon);
    if (Number.isNaN(lat) || Number.isNaN(lon)) return null;
    return { lat, lon };
  } catch (e) {
    console.warn("Geocoding fallito:", e instanceof Error ? e.message : e);
    return null;
  }
}

function serializeClient(c: any, pendingCount?: number) {
  return {
    id: c.id,
    nome: c.name,
    referente: c.referente,
    indirizzo: c.indirizzo,
    raggioKm: c.raggioKm,
    budgetGiornaliero: c.budgetGiornaliero,
    latitude: c.latitude,
    longitude: c.longitude,
    metaAdAccountId: c.metaAdAccountId,
    metaAdAccountName: c.metaAdAccountName,
    usps: Array.isArray(c.usps) ? c.usps.map((u: any) => ({ id: u.id, label: u.label })) : [],
    pendingCampaignsCount: pendingCount,
    createdAt: c.createdAt,
  };
}

/**
 * GET /api/clienti/geocode-suggest?q=...
 * Autocomplete: chiama Nominatim e restituisce fino a 5 suggerimenti (Italia).
 * Endpoint pubblico, ma SUGGERIMENTO: chiamarlo con debounce (>= 300ms) lato
 * frontend per rispettare il rate limit Nominatim (1 req/sec).
 */
router.get("/geocode-suggest", async (req: Request, res: Response): Promise<void> => {
  const q = String(req.query.q || "").trim();
  if (q.length < 3) { res.json([]); return; }
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=5&countrycodes=it&q=${encodeURIComponent(q)}`;
    const resp = await fetch(url, { headers: { "User-Agent": "EdilFlow/1.0" } });
    if (!resp.ok) { res.json([]); return; }
    const data: any = await resp.json();
    const items = Array.isArray(data) ? data.map((d: any) => ({
      displayName: d.display_name,
      lat: parseFloat(d.lat),
      lon: parseFloat(d.lon),
      type: d.type,
    })).filter((d: any) => !Number.isNaN(d.lat) && !Number.isNaN(d.lon)) : [];
    res.json(items);
  } catch (e) {
    console.warn("Geocode-suggest failed:", e instanceof Error ? e.message : e);
    res.json([]);
  }
});

// GET /api/clienti
router.get("/", async (_req: Request, res: Response) => {
  try {
    const clienti = await prisma.client.findMany({
      orderBy: { name: "asc" },
      include: {
        _count: { select: { metaCampaignLinks: { where: { status: "pending" } } } },
        usps:   { select: { id: true, label: true }, orderBy: { label: "asc" } },
      },
    });
    res.json(clienti.map(c => serializeClient(c, c._count.metaCampaignLinks)));
  } catch (e) {
    console.error("Get clienti error:", e);
    res.status(500).json({ error: "Errore nel recupero clienti" });
  }
});

// POST /api/clienti
router.post("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const { nome, referente, indirizzo, raggioKm, budgetGiornaliero } = req.body;
    if (!nome || typeof nome !== "string" || !nome.trim()) {
      res.status(400).json({ error: "Il campo nome è obbligatorio" });
      return;
    }
    const indir = indirizzo?.trim() || null;
    // Geocoding al create se c'e' un indirizzo
    const geo = indir ? await geocodeAddress(indir) : null;
    const c = await prisma.client.create({
      data: {
        name: nome.trim(),
        referente: referente?.trim() || null,
        indirizzo: indir,
        raggioKm:          raggioKm          != null ? Number(raggioKm)          : 30,
        budgetGiornaliero: budgetGiornaliero != null ? Number(budgetGiornaliero) : null,
        latitude:  geo?.lat ?? null,
        longitude: geo?.lon ?? null,
      },
    });
    res.status(201).json(serializeClient(c));
  } catch (e) {
    console.error("Create cliente error:", e);
    res.status(500).json({ error: "Errore nella creazione del cliente" });
  }
});

// PUT /api/clienti/:id
router.put("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { nome, referente, indirizzo, raggioKm, budgetGiornaliero, metaAdAccountId, metaAdAccountName, latitude, longitude, uspIds } = req.body;

    const existing = await prisma.client.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Cliente non trovato" });
      return;
    }

    // Logica geocoding:
    // - se il client passa esplicitamente latitude/longitude (es. dopo aver scelto
    //   da autocomplete) li usiamo direttamente, niente chiamata a Nominatim.
    // - altrimenti, se l'indirizzo e' cambiato, geocodifichiamo lato server.
    const newIndirizzo = indirizzo !== undefined ? (indirizzo?.trim() || null) : existing.indirizzo;
    const indirizzoChanged = indirizzo !== undefined && newIndirizzo !== existing.indirizzo;
    let lat = existing.latitude;
    let lon = existing.longitude;
    if (latitude !== undefined && longitude !== undefined) {
      lat = (latitude == null) ? null : Number(latitude);
      lon = (longitude == null) ? null : Number(longitude);
    } else if (indirizzoChanged) {
      if (newIndirizzo) {
        const geo = await geocodeAddress(newIndirizzo);
        lat = geo?.lat ?? null;
        lon = geo?.lon ?? null;
      } else {
        lat = null;
        lon = null;
      }
    }

    const c = await prisma.client.update({
      where: { id },
      data: {
        name:               nome?.trim()      || existing.name,
        referente:          referente         !== undefined ? (referente?.trim() || null) : existing.referente,
        indirizzo:          newIndirizzo,
        raggioKm:           raggioKm          !== undefined ? (raggioKm          == null ? null : Number(raggioKm))          : existing.raggioKm,
        budgetGiornaliero:  budgetGiornaliero !== undefined ? (budgetGiornaliero == null ? null : Number(budgetGiornaliero)) : existing.budgetGiornaliero,
        latitude:  lat,
        longitude: lon,
        metaAdAccountId:    metaAdAccountId   !== undefined ? (metaAdAccountId   || null) : existing.metaAdAccountId,
        metaAdAccountName:  metaAdAccountName !== undefined ? (metaAdAccountName || null) : existing.metaAdAccountName,
        // Multi-select USP: set() sostituisce completamente le relazioni esistenti
        ...(Array.isArray(uspIds) ? { usps: { set: uspIds.map((id: string) => ({ id })) } } : {}),
      },
      include: { usps: { select: { id: true, label: true }, orderBy: { label: "asc" } } },
    });
    res.json(serializeClient(c));
  } catch (e) {
    console.error("Update cliente error:", e);
    res.status(500).json({ error: "Errore nell'aggiornamento del cliente" });
  }
});

// POST /api/clienti/:id/geocode
// Forza un re-geocoding dell'indirizzo (utile se il primo tentativo ha fallito).
router.post("/:id/geocode", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const existing = await prisma.client.findUnique({ where: { id } });
    if (!existing) { res.status(404).json({ error: "Cliente non trovato" }); return; }
    if (!existing.indirizzo) { res.status(400).json({ error: "Cliente senza indirizzo" }); return; }
    const geo = await geocodeAddress(existing.indirizzo);
    if (!geo) { res.status(404).json({ error: "Indirizzo non geolocalizzabile" }); return; }
    const c = await prisma.client.update({
      where: { id },
      data: { latitude: geo.lat, longitude: geo.lon },
    });
    res.json(serializeClient(c));
  } catch (e) {
    console.error("Geocode cliente error:", e);
    res.status(500).json({ error: "Errore nel geocoding" });
  }
});

/**
 * GET /api/clienti/:id/video-suggestions?limit=5
 *
 * Suggerisce video della libreria da utilizzare per il cliente.
 * Criteri (AND):
 *   1. Video con almeno una USP comune al cliente
 *   2. NON gia' usato dal cliente attuale
 *   3. Geograficamente libero: O mai usato in altri clienti, OPPURE
 *      usato solo in clienti il cui raggio non interseca quello del cliente
 *      attuale (distanza haversine > raggioA + raggioB)
 *
 * Ordinamento: CPL medio crescente (media tra i clienti che lo usano in
 * altre zone). I video "mai usati" hanno CPL null e vanno in fondo.
 */
router.get("/:id/video-suggestions", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const limit = Math.max(1, Math.min(20, parseInt(String(req.query.limit || "5"), 10) || 5));
  try {
    const client = await prisma.client.findUnique({
      where: { id },
      include: { usps: { select: { id: true } } },
    });
    if (!client) { res.status(404).json({ error: "Cliente non trovato" }); return; }

    const clientUspIds = client.usps.map(u => u.id);
    if (clientUspIds.length === 0) {
      res.json({ suggestions: [], reason: "Il cliente non ha USP applicabili. Aggiungi USP nella scheda." });
      return;
    }

    // Tutti i video che hanno almeno una USP compatibile (status completed)
    const candidateVideos = await prisma.video.findMany({
      where: {
        usps: { some: { id: { in: clientUspIds } } },
        status: "completed",
      },
      select: {
        id: true, name: true, storageUrl: true,
        usps: { select: { id: true, label: true } },
        actors: { select: { actor: { select: { name: true } } } },
        metaCampaignLinks: {
          where: { status: "linked" },
          select: {
            clientId: true,
            client: { select: { id: true, name: true, latitude: true, longitude: true, raggioKm: true } },
          },
        },
      },
    });

    // Helper haversine
    function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
      const R = 6371;
      const toRad = (d: number) => d * Math.PI / 180;
      const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
      const a = Math.sin(dLat / 2) ** 2
              + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(a));
    }

    // Per ogni video filtrato:
    //   - escludi se usato dal cliente attuale
    //   - se usato altrove, ogni cliente altrove deve essere geo-distante (no intersezione raggi)
    interface VideoSuggestion {
      id: string; name: string; usp: string | null; actors: string[];
      neverUsed: boolean; usedBy: { id: string; name: string }[];
      cpl: number | null; spend: number; leads: number;
    }
    const eligible: VideoSuggestion[] = [];
    const myLat  = client.latitude;
    const myLon  = client.longitude;
    const myRad  = client.raggioKm ?? 30;

    for (const v of candidateVideos) {
      const otherUsages = v.metaCampaignLinks.filter(l => l.clientId !== id);
      const usedByCurrent = v.metaCampaignLinks.some(l => l.clientId === id);
      if (usedByCurrent) continue; // gia' assegnato

      // Geo check: se ha usi altrove, devono essere tutti fuori dall'intersezione
      if (otherUsages.length > 0) {
        if (myLat == null || myLon == null) {
          // Niente geo per il cliente attuale -> non possiamo decidere -> escludi conservativamente
          continue;
        }
        let conflict = false;
        for (const u of otherUsages) {
          const oc = u.client;
          if (oc.latitude == null || oc.longitude == null) continue; // se cliente altro senza geo, lo trattiamo come "non in conflitto"
          const dist = haversineKm(myLat, myLon, oc.latitude, oc.longitude);
          const minDistForNoOverlap = myRad + (oc.raggioKm ?? 30);
          if (dist <= minDistForNoOverlap) { conflict = true; break; }
        }
        if (conflict) continue;
      }

      // Dedup clienti che usano il video
      const usedByMap = new Map<string, { id: string; name: string }>();
      for (const u of otherUsages) usedByMap.set(u.clientId, { id: u.clientId, name: u.client.name });

      eligible.push({
        id: v.id,
        name: v.name,
        usp: (v.usps || []).map((u: any) => u.label).join(", ") || null,
        actors: v.actors.map(a => a.actor.name).filter(Boolean),
        neverUsed: otherUsages.length === 0,
        usedBy: Array.from(usedByMap.values()),
        cpl: null, spend: 0, leads: 0,
      });
    }

    // Per ogni video usato altrove, calcola CPL medio:
    // - per ogni altro cliente che lo usa, prendiamo spend totale / leads totali (dalle insights cache)
    // - poi media dei CPL dei clienti (non globale: media delle medie per non favorire chi spende molto)
    const token = await getMetaToken(); // best effort: se manca, restiamo con cpl=null
    if (token) {
      // raggruppa per adAccountId
      const accIds = new Set<string>();
      for (const v of eligible) {
        for (const u of v.usedBy) {
          // serve l'adAccountId del cliente "altro"
          // (lo abbiamo nei dati candidateVideos.metaCampaignLinks)
        }
      }
      // Soluzione semplice: fetch ad accounts dei clienti che usano questi video
      const otherClientIds = Array.from(new Set(eligible.flatMap(v => v.usedBy.map(u => u.id))));
      if (otherClientIds.length > 0) {
        const otherClients = await prisma.client.findMany({
          where: { id: { in: otherClientIds } },
          select: { id: true, metaAdAccountId: true, metaCampaignLinks: { where: { status: "linked" }, select: { fbCampaignId: true, videoId: true } } },
        });
        // Lazy import della cache insights da meta.ts. Per non duplicare, faccio fetch diretto.
        const today = new Date();
        const since = new Date(today); since.setDate(today.getDate() - 90);
        const fmt = (d: Date) => d.toISOString().slice(0, 10);
        const timeRange = JSON.stringify({ since: fmt(since), until: fmt(today) });

        // Mappa: videoId -> array di {clientId, spend, leads}
        const usageByVideo = new Map<string, { spend: number; leads: number }[]>();
        for (const oc of otherClients) {
          if (!oc.metaAdAccountId) continue;
          const fields = "campaign_id,spend,actions";
          const url = `https://graph.facebook.com/v25.0/${oc.metaAdAccountId}/insights?level=campaign&fields=${encodeURIComponent(fields)}&time_range=${encodeURIComponent(timeRange)}&limit=200&access_token=${encodeURIComponent(token)}`;
          try {
            const r = await fetch(url);
            const j: any = await r.json();
            if (!r.ok || j.error) continue;
            // Per ogni campagna linkata di questo cliente -> trova videoId
            const linkByCampId = new Map<string, string>();
            for (const l of oc.metaCampaignLinks) {
              if (l.videoId) linkByCampId.set(l.fbCampaignId, l.videoId);
            }
            for (const row of (j.data || []) as any[]) {
              const vid = linkByCampId.get(String(row.campaign_id));
              if (!vid) continue;
              const leadAction = Array.isArray(row.actions) ? row.actions.find((a: any) => a.action_type === "lead") : null;
              const spend = row.spend ? Number(row.spend) : 0;
              const leads = leadAction ? Number(leadAction.value) : 0;
              const list = usageByVideo.get(vid) || [];
              // Aggrega per (videoId, otherClientId): cerca se gia' esiste
              // Per semplicita' raggruppiamo per videoId: ogni voce e' di un cliente unico, sommiamo qui
              const lastForThisClient = list.find(x => (x as any)._cid === oc.id);
              if (lastForThisClient) {
                lastForThisClient.spend += spend;
                lastForThisClient.leads += leads;
              } else {
                list.push({ ...{ _cid: oc.id }, spend, leads } as any);
              }
              usageByVideo.set(vid, list);
            }
          } catch (_) { /* skip */ }
        }
        // Calcola CPL medio per ogni video
        for (const v of eligible) {
          const usages = usageByVideo.get(v.id) || [];
          const cpls = usages
            .map(u => u.leads > 0 ? u.spend / u.leads : null)
            .filter((x): x is number => x !== null);
          if (cpls.length > 0) {
            v.cpl = cpls.reduce((a, b) => a + b, 0) / cpls.length;
            v.spend = usages.reduce((s, u) => s + u.spend, 0);
            v.leads = usages.reduce((s, u) => s + u.leads, 0);
          }
        }
      }
    }

    // Ordina: CPL crescente (null in fondo)
    eligible.sort((a, b) => {
      if (a.cpl == null && b.cpl == null) return a.name.localeCompare(b.name, "it");
      if (a.cpl == null) return 1;
      if (b.cpl == null) return -1;
      return a.cpl - b.cpl;
    });

    res.json({ suggestions: eligible.slice(0, limit), totalEligible: eligible.length });
  } catch (e) {
    console.error("video-suggestions error:", e);
    res.status(500).json({ error: "Errore nel calcolo dei video suggeriti" });
  }
});

// DELETE /api/clienti/:id
router.delete("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const existing = await prisma.client.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Cliente non trovato" });
      return;
    }
    await prisma.client.delete({ where: { id } });
    res.json({ success: true });
  } catch (e) {
    console.error("Delete cliente error:", e);
    res.status(500).json({ error: "Errore nell'eliminazione del cliente" });
  }
});

export default router;
