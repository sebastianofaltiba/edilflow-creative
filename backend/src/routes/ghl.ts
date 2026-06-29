import { Router, Request, Response } from "express";
import prisma from "../prisma.js";

const router = Router();

const GHL_BASE = "https://services.leadconnectorhq.com";
const GHL_LOCATION_ID = "88a7UKCsfLSwxwfiypHw";

async function getGhlToken(): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: "ghlAccessToken" } });
  return row?.value || null;
}

router.get("/calendars", async (_req: Request, res: Response): Promise<void> => {
  try {
    const token = await getGhlToken();
    if (!token) {
      res.status(500).json({ error: "Token GHL non configurato" });
      return;
    }
    const r = await fetch(`${GHL_BASE}/calendars/?locationId=${GHL_LOCATION_ID}`, {
      headers: {
        Accept: "application/json",
        Version: "v3",
        Authorization: `Bearer ${token}`,
      },
    });
    if (!r.ok) {
      res.status(r.status).json({ error: `GHL API error: ${r.status}` });
      return;
    }
    const data = await r.json() as any;
    const calendars = (data.calendars || []).map((c: any) => ({
      id: c.id,
      name: c.name,
    }));
    calendars.sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));
    res.json({ calendars });
  } catch (e) {
    console.error("GET /ghl/calendars error:", e);
    res.status(500).json({ error: "Errore caricamento calendari GHL" });
  }
});

export default router;
