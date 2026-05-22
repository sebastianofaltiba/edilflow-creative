import { Router, Request, Response } from "express";
import prisma from "../prisma.js";

const router = Router();

// GET /api/clienti
router.get("/", async (_req: Request, res: Response) => {
  try {
    const clienti = await prisma.client.findMany({
      orderBy: { name: "asc" },
      include: {
        _count: { select: { metaCampaignLinks: { where: { status: "pending" } } } },
      },
    });
    res.json(clienti.map(c => ({
      id: c.id,
      nome: c.name,
      referente: c.referente,
      indirizzo: c.indirizzo,
      metaAdAccountId: c.metaAdAccountId,
      metaAdAccountName: c.metaAdAccountName,
      pendingCampaignsCount: c._count.metaCampaignLinks,
      createdAt: c.createdAt,
    })));
  } catch (e) {
    console.error("Get clienti error:", e);
    res.status(500).json({ error: "Errore nel recupero clienti" });
  }
});

// POST /api/clienti
router.post("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const { nome, referente, indirizzo } = req.body;
    if (!nome || typeof nome !== "string" || !nome.trim()) {
      res.status(400).json({ error: "Il campo nome è obbligatorio" });
      return;
    }
    const c = await prisma.client.create({
      data: {
        name: nome.trim(),
        referente: referente?.trim() || null,
        indirizzo: indirizzo?.trim() || null,
      },
    });
    res.status(201).json({ id: c.id, nome: c.name, referente: c.referente, indirizzo: c.indirizzo });
  } catch (e) {
    console.error("Create cliente error:", e);
    res.status(500).json({ error: "Errore nella creazione del cliente" });
  }
});

// PUT /api/clienti/:id
router.put("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { nome, referente, indirizzo, metaAdAccountId, metaAdAccountName } = req.body;

    const existing = await prisma.client.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Cliente non trovato" });
      return;
    }

    const c = await prisma.client.update({
      where: { id },
      data: {
        name:               nome?.trim()      || existing.name,
        referente:          referente         !== undefined ? (referente?.trim() || null) : existing.referente,
        indirizzo:          indirizzo         !== undefined ? (indirizzo?.trim() || null) : existing.indirizzo,
        metaAdAccountId:    metaAdAccountId   !== undefined ? (metaAdAccountId   || null) : existing.metaAdAccountId,
        metaAdAccountName:  metaAdAccountName !== undefined ? (metaAdAccountName || null) : existing.metaAdAccountName,
      },
    });
    res.json({
      id: c.id, nome: c.name, referente: c.referente, indirizzo: c.indirizzo,
      metaAdAccountId: c.metaAdAccountId, metaAdAccountName: c.metaAdAccountName,
    });
  } catch (e) {
    console.error("Update cliente error:", e);
    res.status(500).json({ error: "Errore nell'aggiornamento del cliente" });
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
