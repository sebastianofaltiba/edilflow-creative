import { Router, Request, Response } from "express";
import prisma from "../prisma.js";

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
