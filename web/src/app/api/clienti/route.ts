import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { geocodeAddress, geocodeZoneOperative, serializeClient } from "@/lib/clienti-helpers";

export async function GET() {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const { data, error } = await supabase
    .from("clients")
    .select("*, usps(id, label), meta_campaign_links(status, fb_campaign_name)")
    .order("name");

  if (error) {
    console.error("Get clienti error:", error);
    return NextResponse.json({ error: "Errore nel recupero clienti" }, { status: 500 });
  }

  const result = (data || []).map((c: any) => {
    const pendingLinks = (c.meta_campaign_links || []).filter((l: any) => l.status === "pending");
    const prefix = c.meta_campaign_prefix;
    const pendingCount = prefix
      ? pendingLinks.filter((l: any) => l.fb_campaign_name.includes(prefix)).length
      : pendingLinks.length;
    return serializeClient(c, pendingCount);
  });

  return NextResponse.json(result);
}

export async function POST(req: NextRequest) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;

  const body = await req.json();
  const {
    nome, referente, projectManager, indirizzo, raggioKm, budgetGiornaliero,
    setter, obiettivoAppuntamenti, orariAppuntamenti, durataAppuntamenti,
    distanzaAppuntamenti, zoneOperative,
  } = body;

  if (!nome || typeof nome !== "string" || !nome.trim()) {
    return NextResponse.json({ error: "Il campo nome è obbligatorio" }, { status: 400 });
  }

  const indir = indirizzo?.trim() || null;
  const geo = indir ? await geocodeAddress(indir) : null;
  const geocodedZone = zoneOperative ? await geocodeZoneOperative(zoneOperative) : null;

  const { data, error } = await supabase
    .from("clients")
    .insert({
      name: nome.trim(),
      referente: referente?.trim() || null,
      project_manager: projectManager?.trim() || null,
      indirizzo: indir,
      raggio_km: raggioKm != null ? Number(raggioKm) : 30,
      budget_giornaliero: budgetGiornaliero != null ? Number(budgetGiornaliero) : null,
      setter: setter?.trim() || null,
      obiettivo_appuntamenti: obiettivoAppuntamenti != null ? Number(obiettivoAppuntamenti) : null,
      orari_appuntamenti: orariAppuntamenti?.trim() || null,
      durata_appuntamenti: durataAppuntamenti?.trim() || null,
      distanza_appuntamenti: distanzaAppuntamenti?.trim() || null,
      zone_operative: geocodedZone,
      latitude: geo?.lat ?? null,
      longitude: geo?.lon ?? null,
    })
    .select()
    .single();

  if (error) {
    console.error("Create cliente error:", error);
    return NextResponse.json({ error: "Errore nella creazione del cliente" }, { status: 500 });
  }

  return NextResponse.json(serializeClient(data), { status: 201 });
}
