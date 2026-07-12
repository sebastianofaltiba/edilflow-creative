import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export type Profile = {
  id: string;
  email: string;
  nome: string;
  ruolo: string;
  pod_id: string | null;
  client_id: string | null;
  attivo: boolean;
};

export type AuthContext = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  profile: Profile;
};

/**
 * Verifica che ci sia un utente autenticato e attivo, carica il suo profilo.
 * Ritorna { error: NextResponse } se non autenticato (401) — il chiamante
 * deve controllare `if ("error" in result) return result.error;`.
 */
export async function requireAuth(): Promise<AuthContext | { error: NextResponse }> {
  const supabase = await createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();

  if (userError || !user) {
    return { error: NextResponse.json({ error: "Non autenticato" }, { status: 401 }) };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, email, nome, ruolo, pod_id, client_id, attivo")
    .eq("id", user.id)
    .single();

  if (profileError || !profile || !profile.attivo) {
    return { error: NextResponse.json({ error: "Non autenticato" }, { status: 401 }) };
  }

  return { supabase, profile: profile as Profile };
}

/**
 * Verifica che il ruolo dell'utente sia tra quelli consentiti.
 * Va chiamato DOPO requireAuth(). Ritorna null se autorizzato, altrimenti
 * la NextResponse 403 da restituire.
 */
export function requireRole(profile: Profile, allowedRoles: string[]): NextResponse | null {
  if (!allowedRoles.includes(profile.ruolo)) {
    return NextResponse.json({ error: "Permesso negato" }, { status: 403 });
  }
  return null;
}
