import { Router, Request, Response } from "express";
import multer from "multer";
import { uploadActorPhoto, getPresignedUrl, deleteFile } from "../services/VideoService.js";
import { computeEmbeddingFromBuffer } from "../services/FaceRecognitionService.js";
import prisma from "../prisma.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max per foto attore
});

// GET /api/actors
router.get("/", async (req: Request, res: Response) => {
  try {
    const actors = await prisma.actor.findMany({
      orderBy: { name: "asc" },
      include: { _count: { select: { videos: true } } },
    });

    const result = await Promise.all(
      actors.map(async (a) => ({
        id: a.id,
        name: a.name,
        gender: a.gender,
        region: a.region,
        photoUrl: a.photoUrl ? await getPresignedUrl(a.photoUrl) : null,
        videoCount: a._count.videos,
      }))
    );

    res.status(200).json(result);
  } catch (error) {
    console.error("Get actors error:", error);
    res.status(500).json({ error: "Failed to fetch actors" });
  }
});

// POST /api/actors
router.post("/", upload.single("photo"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, gender, region } = req.body;

    if (!name) {
      res.status(400).json({ error: "name is required" });
      return;
    }

    let photoUrl: string | null = null;
    let faceEmbedding: number[] = [];
    if (req.file) {
      photoUrl = await uploadActorPhoto(name, req.file.buffer, req.file.mimetype);
      const emb = await computeEmbeddingFromBuffer(req.file.buffer);
      if (emb) faceEmbedding = Array.from(emb);
    }

    const actor = await prisma.actor.create({
      data: {
        name,
        gender: gender || null,
        region: region || null,
        photoUrl,
        faceEmbedding,
      },
    });

    res.status(201).json({
      id: actor.id,
      name: actor.name,
      gender: actor.gender,
      region: actor.region,
      photoUrl: actor.photoUrl ? await getPresignedUrl(actor.photoUrl) : null,
    });
  } catch (error) {
    console.error("Create actor error:", error);
    res.status(500).json({ error: "Failed to create actor" });
  }
});

// PUT /api/actors/:id
router.put("/:id", upload.single("photo"), async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { name, gender, region } = req.body;

    const existing = await prisma.actor.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Actor not found" });
      return;
    }

    let photoUrl = existing.photoUrl;
    let faceEmbedding: number[] | undefined;
    if (req.file) {
      photoUrl = await uploadActorPhoto(name || existing.name, req.file.buffer, req.file.mimetype);
      if (existing.photoUrl) deleteFile(existing.photoUrl);
      const emb = await computeEmbeddingFromBuffer(req.file.buffer);
      if (emb) faceEmbedding = Array.from(emb);
    }

    const actor = await prisma.actor.update({
      where: { id },
      data: {
        name: name || existing.name,
        gender: gender !== undefined ? (gender || null) : existing.gender,
        region: region !== undefined ? (region || null) : existing.region,
        photoUrl,
        ...(faceEmbedding ? { faceEmbedding } : {}),
      },
    });

    res.status(200).json({
      id: actor.id,
      name: actor.name,
      gender: actor.gender,
      region: actor.region,
      photoUrl: actor.photoUrl ? await getPresignedUrl(actor.photoUrl) : null,
    });
  } catch (error) {
    console.error("Update actor error:", error);
    res.status(500).json({ error: "Failed to update actor" });
  }
});

// DELETE /api/actors/:id
router.delete("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const existing = await prisma.actor.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: "Actor not found" });
      return;
    }

    await prisma.actor.delete({ where: { id } });
    if (existing.photoUrl) deleteFile(existing.photoUrl);
    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Delete actor error:", error);
    res.status(500).json({ error: "Failed to delete actor" });
  }
});

export default router;
