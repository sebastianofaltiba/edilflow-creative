/**
 * Geocoding via Nominatim (OpenStreetMap, gratuito, no API key).
 * Best-effort: in caso di errore o no risultati, non blocca il salvataggio del cliente.
 * Limite di cortesia Nominatim: max 1 req/sec, serve User-Agent identificativo.
 */
export async function geocodeAddress(address: string): Promise<{ lat: number; lon: number } | null> {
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

export async function geocodeZoneOperative(zones: any): Promise<string | null> {
  const arr = typeof zones === "string" ? JSON.parse(zones) : zones;
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const result = [];
  for (const z of arr) {
    if (z.tipo === "raggio" && z.indirizzo && (z.lat == null || z.lon == null)) {
      const geo = await geocodeAddress(z.indirizzo);
      result.push({ ...z, lat: geo?.lat ?? null, lon: geo?.lon ?? null });
    } else if ((z.tipo === "provincia" || z.tipo === "citta") && z.nome && (z.lat == null || z.lon == null)) {
      const geo = await geocodeAddress(z.nome);
      result.push({ ...z, lat: geo?.lat ?? null, lon: geo?.lon ?? null });
    } else {
      result.push(z);
    }
  }
  return JSON.stringify(result);
}

/**
 * Converte una riga "clients" (snake_case, Supabase) nel contratto JSON
 * camelCase esposto al frontend (stesso shape della vecchia API Express).
 */
export function serializeClient(c: any, pendingCount?: number) {
  return {
    id: c.id,
    nome: c.name,
    referente: c.referente,
    projectManager: c.project_manager,
    indirizzo: c.indirizzo,
    raggioKm: c.raggio_km,
    budgetGiornaliero: c.budget_giornaliero,
    setter: c.setter,
    obiettivoAppuntamenti: c.obiettivo_appuntamenti,
    orariAppuntamenti: c.orari_appuntamenti,
    durataAppuntamenti: c.durata_appuntamenti,
    distanzaAppuntamenti: c.distanza_appuntamenti,
    zoneOperative: c.zone_operative ? JSON.parse(c.zone_operative) : null,
    latitude: c.latitude,
    longitude: c.longitude,
    metaAdAccountId: c.meta_ad_account_id,
    metaAdAccountName: c.meta_ad_account_name,
    metaCampaignPrefix: c.meta_campaign_prefix,
    attivo: c.attivo ?? true,
    usps: Array.isArray(c.usps) ? c.usps.map((u: any) => ({ id: u.id, label: u.label })) : [],
    pendingCampaignsCount: pendingCount,
    createdAt: c.created_at,
  };
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
