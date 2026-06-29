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

router.get("/appointments-count", async (req: Request, res: Response): Promise<void> => {
  try {
    const token = await getGhlToken();
    if (!token) { res.status(500).json({ error: "Token GHL non configurato" }); return; }

    const calendarIds = String(req.query.calendarIds || "").split(",").filter(Boolean);
    const since = String(req.query.since || "");
    const until = String(req.query.until || "");
    if (!calendarIds.length || !since || !until) {
      res.json({ total: 0 });
      return;
    }

    const sinceDate = new Date(since + "T00:00:00Z");
    const untilDate = new Date(until + "T23:59:59Z");
    const sinceMs = sinceDate.getTime();
    // Appointments booked in the period could be scheduled far ahead — fetch up to 6 months after
    const farEndMs = new Date(untilDate.getTime() + 180 * 86400000).getTime();

    let total = 0;
    for (const calId of calendarIds) {
      const url = `${GHL_BASE}/calendars/events?locationId=${GHL_LOCATION_ID}&calendarId=${encodeURIComponent(calId)}&startTime=${sinceMs}&endTime=${farEndMs}`;
      const r = await fetch(url, {
        headers: {
          Accept: "application/json",
          Version: "2021-04-15",
          Authorization: `Bearer ${token}`,
        },
      });
      if (!r.ok) continue;
      const data = await r.json() as any;
      const events = data.events || [];
      for (const ev of events) {
        if (ev.deleted) continue;
        const added = new Date(ev.dateAdded);
        if (added >= sinceDate && added <= untilDate) total++;
      }
    }

    res.json({ total });
  } catch (e) {
    console.error("GET /ghl/appointments-count error:", e);
    res.status(500).json({ error: "Errore conteggio appuntamenti" });
  }
});

export default router;
