import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { geocodeAddress, geocodeZoneOperative, serializeClient } from "@/lib/clienti-helpers";

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const body = await req.json();
  const {
    nome, referente, projectManager, indirizzo, raggioKm, budgetGiornaliero,
    metaAdAccountId, metaAdAccountName, metaCampaignPrefix, latitude, longitude,
    uspIds, setter, obiettivoAppuntamenti, orariAppuntamenti, durataAppuntamenti,
    distanzaAppuntamenti, zoneOperative, attivo,
  } = body;

  const { data: existing, error: findError } = await supabase.from("clients").select("*").eq("id", id).single();
  if (findError || !existing) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }

  const newIndirizzo = indirizzo !== undefined ? (indirizzo?.trim() || null) : existing.indirizzo;
  const indirizzoChanged = indirizzo !== undefined && newIndirizzo !== existing.indirizzo;
  let lat = existing.latitude;
  let lon = existing.longitude;
  if (latitude !== undefined && longitude !== undefined) {
    lat = latitude == null ? null : Number(latitude);
    lon = longitude == null ? null : Number(longitude);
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

  const update: any = {
    name: nome?.trim() || existing.name,
    referente: referente !== undefined ? (referente?.trim() || null) : existing.referente,
    project_manager: projectManager !== undefined ? (projectManager?.trim() || null) : existing.project_manager,
    indirizzo: newIndirizzo,
    raggio_km: raggioKm !== undefined ? (raggioKm == null ? null : Number(raggioKm)) : existing.raggio_km,
    budget_giornaliero: budgetGiornaliero !== undefined ? (budgetGiornaliero == null ? null : Number(budgetGiornaliero)) : existing.budget_giornaliero,
    latitude: lat,
    longitude: lon,
    setter: setter !== undefined ? (setter?.trim() || null) : existing.setter,
    obiettivo_appuntamenti: obiettivoAppuntamenti !== undefined ? (obiettivoAppuntamenti == null ? null : Number(obiettivoAppuntamenti)) : existing.obiettivo_appuntamenti,
    orari_appuntamenti: orariAppuntamenti !== undefined ? (orariAppuntamenti?.trim() || null) : existing.orari_appuntamenti,
    durata_appuntamenti: durataAppuntamenti !== undefined ? (durataAppuntamenti?.trim() || null) : existing.durata_appuntamenti,
    distanza_appuntamenti: distanzaAppuntamenti !== undefined ? (distanzaAppuntamenti?.trim() || null) : existing.distanza_appuntamenti,
    zone_operative: zoneOperative !== undefined ? (zoneOperative ? await geocodeZoneOperative(zoneOperative) : null) : existing.zone_operative,
    meta_ad_account_id: metaAdAccountId !== undefined ? (metaAdAccountId || null) : existing.meta_ad_account_id,
    meta_ad_account_name: metaAdAccountName !== undefined ? (metaAdAccountName || null) : existing.meta_ad_account_name,
    meta_campaign_prefix: metaCampaignPrefix !== undefined ? (metaCampaignPrefix?.trim() || null) : existing.meta_campaign_prefix,
    attivo: attivo !== undefined ? Boolean(attivo) : existing.attivo,
  };

  const { data, error } = await supabase.from("clients").update(update).eq("id", id).select().single();
  if (error) {
    console.error("Update cliente error:", error);
    return NextResponse.json({ error: "Errore nell'aggiornamento del cliente" }, { status: 500 });
  }

  // Multi-select USP: sostituisce completamente le relazioni esistenti (client_usps)
  if (Array.isArray(uspIds)) {
    await supabase.from("client_usps").delete().eq("client_id", id);
    if (uspIds.length > 0) {
      await supabase.from("client_usps").insert(uspIds.map((uspId: string) => ({ client_id: id, usp_id: uspId })));
    }
  }

  const { data: uspLinks } = await supabase.from("client_usps").select("usp_id").eq("client_id", id);
  const { data: usps } = await supabase
    .from("usps")
    .select("id, label")
    .in("id", (uspLinks || []).map((r: any) => r.usp_id));

  return NextResponse.json(serializeClient({ ...data, usps: usps || [] }));
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("clients").select("id").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }

  const { error } = await supabase.from("clients").delete().eq("id", id);
  if (error) {
    console.error("Delete cliente error:", error);
    return NextResponse.json({ error: "Errore nell'eliminazione del cliente" }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
