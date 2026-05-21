import { Router, Request, Response } from "express";

const router = Router();

const GRAPH_VERSION = "v25.0";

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
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) {
    res.status(503).json({
      error: "META_ACCESS_TOKEN non configurato in .env — l'integrazione Facebook non è ancora attiva.",
    });
    return;
  }

  try {
    const fields = "id,name,account_status,business{id,name},currency,timezone_name";
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/me/adaccounts?fields=${encodeURIComponent(fields)}&limit=110&access_token=${encodeURIComponent(token)}`;

    const fbRes = await fetch(url);
    const json: any = await fbRes.json();

    if (!fbRes.ok || json.error) {
      const msg = json?.error?.message || `Errore Graph API (${fbRes.status})`;
      res.status(502).json({ error: `Facebook: ${msg}` });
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

export default router;
