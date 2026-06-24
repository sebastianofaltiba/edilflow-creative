import { Router, Request, Response } from "express";
import multer from "multer";
import { uploadHookVideo, getPresignedUrl, deleteFile } from "../services/VideoService.js";
import prisma from "../prisma.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
});

router.get("/", async (_req: Request, res: Response) => {
  try {
    const hooks = await prisma.hook.findMany({
      orderBy: { createdAt: "desc" },
      include: { video: { select: { id: true, name: true } } },
    });
    const result = await Promise.all(
      hooks.map(async (h) => ({
        id: h.id,
        name: h.name,
        videoId: h.videoId,
        videoName: h.video.name,
        storageUrl: h.storageUrl,
        videoUrl: h.storageUrl ? await getPresignedUrl(h.storageUrl) : null,
        createdAt: h.createdAt,
      }))
    );
    res.json(result);
  } catch (e) {
    console.error("Get hooks error:", e);
    res.status(500).json({ error: "Errore nel caricamento degli hook" });
  }
});

router.put("/:id/video", upload.single("video"), async (req: Request, res: Response): Promise<void> => {
  try {
    const hook = await prisma.hook.findUnique({ where: { id: req.params.id } });
    if (!hook) { res.status(404).json({ error: "Hook non trovato" }); return; }
    if (!req.file) { res.status(400).json({ error: "Nessun file video" }); return; }

    if (hook.storageUrl) {
      try { await deleteFile(hook.storageUrl); } catch (_) {}
    }

    const storageUrl = await uploadHookVideo(hook.name, req.file.buffer, req.file.mimetype);
    await prisma.hook.update({ where: { id: hook.id }, data: { storageUrl } });
    const videoUrl = await getPresignedUrl(storageUrl);
    res.json({ success: true, storageUrl, videoUrl });
  } catch (e) {
    console.error("Upload hook video error:", e);
    res.status(500).json({ error: "Errore nell'upload del video hook" });
  }
});

router.delete("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const hook = await prisma.hook.findUnique({ where: { id: req.params.id } });
    if (hook?.storageUrl) {
      try { await deleteFile(hook.storageUrl); } catch (_) {}
    }
    await prisma.hook.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (e) {
    console.error("Delete hook error:", e);
    res.status(500).json({ error: "Errore nell'eliminazione dell'hook" });
  }
});

export default router;
