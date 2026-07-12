import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { geocodeAddress, serializeClient } from "@/lib/clienti-helpers";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAuth();
  if ("error" in ctx) return ctx.error;
  const { supabase } = ctx;
  const { id } = await params;

  const { data: existing } = await supabase.from("clients").select("*").eq("id", id).single();
  if (!existing) {
    return NextResponse.json({ error: "Cliente non trovato" }, { status: 404 });
  }
  if (!existing.indirizzo) {
    return NextResponse.json({ error: "Cliente senza indirizzo" }, { status: 400 });
  }

  const geo = await geocodeAddress(existing.indirizzo);
  if (!geo) {
    return NextResponse.json({ error: "Indirizzo non geolocalizzabile" }, { status: 404 });
  }

  const { data, error } = await supabase
    .from("clients")
    .update({ latitude: geo.lat, longitude: geo.lon })
    .eq("id", id)
    .select()
    .single();

  if (error) {
    console.error("Geocode cliente error:", error);
    return NextResponse.json({ error: "Errore nel geocoding" }, { status: 500 });
  }

  return NextResponse.json(serializeClient(data));
}
