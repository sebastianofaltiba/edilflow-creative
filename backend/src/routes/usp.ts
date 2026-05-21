import { Router, Request, Response } from "express";
import prisma from "../prisma.js";

const router = Router();

// GET /api/usp
router.get("/", async (req: Request, res: Response) => {
  try {
    const usps = await prisma.uSP.findMany({
      orderBy: { label: "asc" },
      include: { _count: { select: { videos: true } } },
    });

    res.status(200).json(
      usps.map((u) => ({
        id: u.id,
        label: u.label,
        description: u.description,
        videoCount: u._count.videos,
      }))
    );
  } catch (error) {
    console.error("Get USPs error:", error);
    res.status(500).json({ error: "Failed to fetch USPs" });
  }
});

// POST /api/usp
router.post("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const { label, description } = req.body;

    if (!label || !description) {
      res.status(400).json({ error: "label and description are required" });
      return;
    }

    const usp = await prisma.uSP.create({ data: { label, description } });
    res.status(201).json({ id: usp.id, label: usp.label, description: usp.description, videoCount: 0 });
  } catch (error: any) {
    console.error("Create USP error:", error);
    if (error.code === "P2002") {
      res.status(409).json({ error: "USP label already exists" });
      return;
    }
    res.status(500).json({ error: "Failed to create USP" });
  }
});

// PUT /api/usp/:id
router.put("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { label, description } = req.body;

    const existing = await prisma.uSP.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "USP not found" });
      return;
    }

    const usp = await prisma.uSP.update({
      where: { id },
      data: {
        label: label || existing.label,
        description: description !== undefined ? description : existing.description,
      },
    });

    res.status(200).json({ id: usp.id, label: usp.label, description: usp.description });
  } catch (error: any) {
    console.error("Update USP error:", error);
    if (error.code === "P2002") {
      res.status(409).json({ error: "USP label already exists" });
      return;
    }
    res.status(500).json({ error: "Failed to update USP" });
  }
});

// DELETE /api/usp/:id
router.delete("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const existing = await prisma.uSP.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "USP not found" });
      return;
    }

    await prisma.uSP.delete({ where: { id } });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Delete USP error:", error);
    res.status(500).json({ error: "Failed to delete USP" });
  }
});

export default router;
