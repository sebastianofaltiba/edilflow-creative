import { Router, Request, Response } from "express";
import { getMetaToken, setMetaToken, clearMetaToken } from "../services/SettingsService.js";

const router = Router();

/**
 * GET /api/settings/meta-token
 * Non restituisce il token in chiaro: solo info di stato (configurato o no, ultimi 4 char).
 */
router.get("/meta-token", async (_req: Request, res: Response): Promise<void> => {
  try {
    const token = await getMetaToken();
    if (!token) {
      res.json({ configured: false, last4: null, source: null });
      return;
    }
    // Determina la fonte (DB override o env)
    const fromEnv = !!process.env.META_ACCESS_TOKEN;
    res.json({
      configured: true,
      last4: token.slice(-4),
      source: fromEnv && token === process.env.META_ACCESS_TOKEN ? "env" : "db",
    });
  } catch (e) {
    console.error("GET meta-token error:", e);
    res.status(500).json({ error: "Errore lettura impostazioni" });
  }
});

/**
 * PUT /api/settings/meta-token
 * Body: { token: string }
 * Valida il token chiamando /me sulla Graph API; se ok lo salva.
 */
router.put("/meta-token", async (req: Request, res: Response): Promise<void> => {
  try {
    const token = String((req.body || {}).token || "").trim();
    if (!token) {
      res.status(400).json({ error: "Token vuoto" });
      return;
    }
    if (token.length < 20) {
      res.status(400).json({ error: "Token troppo corto, sembra non valido" });
      return;
    }

    // Verifica chiamando /me su Graph API
    const url = `https://graph.facebook.com/v25.0/me?access_token=${encodeURIComponent(token)}`;
    let fbJson: any;
    try {
      const r = await fetch(url);
      fbJson = await r.json();
      if (!r.ok || fbJson.error) {
        const msg = fbJson?.error?.message || `HTTP ${r.status}`;
        res.status(400).json({ error: `Token non valido: ${msg}` });
        return;
      }
    } catch (e) {
      res.status(502).json({ error: "Impossibile validare il token con Facebook" });
      return;
    }

    await setMetaToken(token);
    res.json({
      success: true,
      configured: true,
      last4: token.slice(-4),
      validatedAs: { id: fbJson.id, name: fbJson.name },
    });
  } catch (e) {
    console.error("PUT meta-token error:", e);
    res.status(500).json({ error: "Errore salvataggio token" });
  }
});

/**
 * DELETE /api/settings/meta-token
 * Rimuove l'override DB del token; torna ad usare quello in .env (se presente).
 */
router.delete("/meta-token", async (_req: Request, res: Response): Promise<void> => {
  try {
    await clearMetaToken();
    res.json({ success: true });
  } catch (e) {
    console.error("DELETE meta-token error:", e);
    res.status(500).json({ error: "Errore reset token" });
  }
});

export default router;
