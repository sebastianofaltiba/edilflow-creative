import { Router, Request, Response } from "express";
import multer from "multer";
import { z } from "zod";
import {
  createFingerprint,
  uploadToMinio,
  checkDuplicate,
  createVideo,
  getVideoById,
  getPresignedUrl,
  getFileAsBase64,
  promoteDraftToActorPhoto,
  deleteFile,
} from "../services/VideoService.js";
import {
  analyzeVideo,
  updateVideoWithAnalysis,
} from "../services/GeminiService.js";
import { detectActorCandidates, ActorCandidate } from "../services/FaceRecognitionService.js";
import { Prisma } from "@prisma/client";
import prisma from "../prisma.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB max
});

const VideoUploadSchema = z.object({
  name: z.string().min(1, "Video name is required"),
});

const VideoConfirmSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  spokenCopy: z.string().nullable().optional(),
  hook: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  cta: z.string().nullable().optional(),
  uspLabels: z.array(z.string().min(1)).min(1, "Almeno una USP richiesta"),
  seasonality: z.array(z.string()).default([]),
  actors: z.array(z.object({
    actorId: z.string().optional(),
    name: z.string().optional(),
    gender: z.string().nullable().optional(),
    region: z.string().nullable().optional(),
    confidence: z.number().optional(),
    embedding: z.array(z.number()).optional(),
    photoStorageUrl: z.string().optional(),
    photoIsTempDraft: z.boolean().optional(),
  })).default([]),
});

// POST /api/videos/upload
router.post(
  "/upload",
  upload.single("video"),
  async (req: Request, res: Response): Promise<void> => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "No video file provided" });
        return;
      }

      const validation = VideoUploadSchema.safeParse(req.body);
      if (!validation.success) {
        res.status(400).json({ errors: validation.error.flatten() });
        return;
      }

      const { name } = validation.data;

      // Optional pre-selection from user
      const preSelectedUsp: string | undefined = req.body.uspLabel || undefined;
      let preSelectedActorIds: string[] = [];
      if (req.body.actorIds) {
        try {
          const parsed = JSON.parse(req.body.actorIds);
          if (Array.isArray(parsed) && parsed.every((id: unknown) => typeof id === "string")) {
            preSelectedActorIds = parsed;
          }
        } catch {
          res.status(400).json({ error: "actorIds must be a valid JSON array of strings" });
          return;
        }
      }

      const fileBuffer = req.file.buffer;
      const fingerprint = createFingerprint(fileBuffer);

      const existingVideo = await checkDuplicate(fingerprint);
      if (existingVideo) {
        res.status(409).json({
          message: "Duplicate video detected",
          video: existingVideo,
        });
        return;
      }

      const storageUrl = await uploadToMinio(name, fileBuffer);
      const video = await createVideo({ name, fingerprint, storageUrl });

      // Build partial data if user pre-selected anything
      const hasUsp = !!preSelectedUsp;
      const hasActors = preSelectedActorIds.length > 0;

      if (hasUsp && hasActors) {
        // Skip Gemini entirely — build analysis from pre-selected data
        const actors = preSelectedActorIds.map((id) => ({ actorId: id, name: "", confidence: 1.0 }));
        const partialAnalysis = {
          description: "",
          actors,
          usp: preSelectedUsp!,
          seasonality: [],
          duration: 0,
        };
        await updateVideoWithAnalysis(video.id, partialAnalysis as any);
        console.log(`✓ Skipped Gemini (pre-selected) — video ${video.id}`);
      } else {
        // Trigger Gemini analysis (possibly with partial pre-selection hints)
        triggerAnalysis(video.id, storageUrl, preSelectedUsp, preSelectedActorIds);
      }

      res.status(200).json({
        id: video.id,
        name: video.name,
        status: "analyzing",
        createdAt: video.createdAt,
      });
    } catch (error) {
      console.error("Upload error:", error);
      res.status(500).json({
        error: "Failed to upload video",
        details: error instanceof Error ? error.message : String(error),
      });
    }
  }
);

// GET /api/videos/analysis-status/:id
router.get("/analysis-status/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const video = await prisma.video.findUnique({ where: { id } });

    if (!video) {
      res.status(404).json({ error: "Video not found" });
      return;
    }

    if (video.status === "pending_review") {
      const analysis = video.analysisData as any;
      // Arricchisci candidates con presigned URL della foto
      if (analysis?.candidates) {
        for (const c of analysis.candidates) {
          if (c.photoStorageUrl) {
            try { c.photoUrl = await getPresignedUrl(c.photoStorageUrl); } catch {}
          }
        }
      }
      res.status(200).json({
        id: video.id,
        name: video.name,
        status: "pending_review",
        analysis,
      });
      return;
    }

    if (video.status === "analysis_failed") {
      const data = video.analysisData as any;
      res.status(200).json({
        id: video.id,
        name: video.name,
        status: "analysis_failed",
        error: data?.error || "Errore sconosciuto",
      });
      return;
    }

    if (video.status === "completed") {
      const full = await getVideoById(id);
      res.status(200).json({
        id: video.id,
        name: video.name,
        status: "completed",
        description: full?.description,
        seasonality: full?.seasonality,
        usps: (full?.usps || []).map((u: any) => u.label),
        actors: ((full?.actors ?? []) as Prisma.VideoActorGetPayload<{ include: { actor: true } }>[]).map((va) => ({
          id: va.actor.id,
          name: va.actor.name,
          gender: va.actor.gender,
          region: va.actor.region,
          confidence: va.confidence,
        })),
      });
      return;
    }

    // still analyzing
    res.status(200).json({ id: video.id, name: video.name, status: "analyzing" });
  } catch (error) {
    console.error("Analysis status error:", error);
    res.status(500).json({ error: "Failed to fetch analysis status" });
  }
});

// POST /api/videos/:id/confirm — user approves edited metadata
router.post("/:id/confirm", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;

    const validation = VideoConfirmSchema.safeParse(req.body);
    if (!validation.success) {
      res.status(400).json({ errors: validation.error.flatten() });
      return;
    }
    const { name, description, spokenCopy, hook, body, cta, uspLabels, seasonality, actors } = validation.data;

    const video = await prisma.video.findUnique({ where: { id } });
    if (!video) {
      res.status(404).json({ error: "Video not found" });
      return;
    }

    // Trova tutte le USP per label
    const usps = await prisma.uSP.findMany({ where: { label: { in: uspLabels } } });
    if (usps.length === 0) {
      res.status(400).json({ error: `Nessuna USP trovata per: ${uspLabels.join(", ")}` });
      return;
    }

    // Save video metadata
    await prisma.video.update({
      where: { id },
      data: {
        ...(name && typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
        description: description ?? null,
        spokenCopy: spokenCopy ?? null,
        hook: hook ?? null,
        body: body ?? null,
        cta: cta ?? null,
        seasonality,
        usps: { set: usps.map(u => ({ id: u.id })) },
        status: "completed",
        analysisData: Prisma.DbNull,
      },
    });

    // Pulisci link esistenti video↔attore
    await prisma.videoActor.deleteMany({ where: { videoId: id } });

    // Tieni traccia delle foto draft da cancellare se non confermate
    const allDrafts: string[] = ((video.analysisData as any)?.candidates || [])
      .filter((c: any) => c.photoIsTempDraft && c.photoStorageUrl)
      .map((c: any) => c.photoStorageUrl);
    const draftsToKeep = new Set<string>(); // verranno promossi a actors/

    for (const a of actors ?? []) {
      let actorId: string;

      if (a.actorId) {
        // Attore esistente: link diretto
        actorId = a.actorId;

        // Permetti update di name/gender/region per attori esistenti durante la review
        const updates: any = {};
        if (a.name && typeof a.name === "string") updates.name = a.name.trim();
        if (a.gender !== undefined) updates.gender = a.gender === "?" || !a.gender ? null : a.gender;
        if (a.region !== undefined) updates.region = a.region || null;
        if (Object.keys(updates).length > 0) {
          await prisma.actor.update({ where: { id: actorId }, data: updates });
        }
      } else {
        // Nuovo attore: promuovi la foto draft → actors/, crea record con embedding
        let photoUrl: string | null = null;
        if (a.photoStorageUrl) {
          if (a.photoIsTempDraft) {
            photoUrl = await promoteDraftToActorPhoto(a.photoStorageUrl, a.name || "actor");
            draftsToKeep.add(a.photoStorageUrl);
          } else {
            photoUrl = a.photoStorageUrl;
          }
        }
        const created = await prisma.actor.create({
          data: {
            name: a.name || "Senza nome",
            gender: a.gender === "?" || !a.gender ? null : a.gender,
            region: a.region || null,
            photoUrl,
            faceEmbedding: Array.isArray(a.embedding) ? a.embedding : [],
          },
        });
        actorId = created.id;
      }

      await prisma.videoActor.create({
        data: { videoId: id, actorId, confidence: a.confidence ?? 0.9 },
      });
    }

    // Cancella i draft non promossi (l'utente ha rimosso/scartato quei candidati)
    for (const draftKey of allDrafts) {
      if (!draftsToKeep.has(draftKey)) {
        await deleteFile(draftKey);
      }
    }

    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Confirm error:", error);
    res.status(500).json({
      error: "Failed to confirm video",
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

// DELETE /api/videos/:id
router.delete("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const video = await prisma.video.findUnique({ where: { id } });
    if (!video) {
      res.status(404).json({ error: "Video not found" });
      return;
    }
    // Pulisci draft photos dai candidati se ancora in pending_review
    const candidates = ((video.analysisData as any)?.candidates || []) as any[];
    for (const c of candidates) {
      if (c.photoIsTempDraft && c.photoStorageUrl) {
        await deleteFile(c.photoStorageUrl);
      }
    }

    await prisma.video.delete({ where: { id } });
    deleteFile(video.storageUrl);
    res.status(200).json({ success: true });
  } catch (error) {
    console.error("Delete video error:", error);
    res.status(500).json({ error: "Failed to delete video" });
  }
});

// GET /api/videos/:id/url — presigned URL for video playback
router.get("/:id/url", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const video = await prisma.video.findUnique({ where: { id } });
    if (!video) {
      res.status(404).json({ error: "Video not found" });
      return;
    }
    const videoUrl = await getPresignedUrl(video.storageUrl);
    res.status(200).json({ videoUrl });
  } catch (error) {
    console.error("Get video URL error:", error);
    res.status(500).json({ error: "Failed to get video URL" });
  }
});

// GET /api/videos — lista TUTTI i video (completed + pending_review + analyzing)
router.get("/", async (req: Request, res: Response) => {
  try {
    const videos = await prisma.video.findMany({
      orderBy: { name: "asc" },
      include: {
        usps: { select: { id: true, label: true }, orderBy: { label: "asc" } },
        actors: { include: { actor: true } },
      },
    });
    // Ordina attori alfabeticamente all'interno di ogni video
    for (const v of videos) {
      (v.actors as any[]).sort((a, b) => (a.actor.name || "").localeCompare(b.actor.name || ""));
    }

    res.status(200).json(
      videos.map((v) => {
        // Per video pending_review usa i dati di analysisData come anteprima
        const analysisData = (v.analysisData as any) || {};
        const isPending = v.status === "pending_review";
        const isAnalyzing = v.status === "analyzing";
        const isFailed = v.status === "analysis_failed";

        return {
          id: v.id,
          name: v.name,
          status: v.status,
          updatedAt: v.updatedAt,
          analysisError: isFailed ? (analysisData.error || "Errore sconosciuto") : null,
          description: isPending ? analysisData.description : v.description,
          duration: v.duration,
          seasonality: isPending ? (analysisData.seasonality || []) : v.seasonality,
          usp: isPending
            ? analysisData.usp || null
            : (v.usps || []).map((u: any) => u.label).join(", ") || null,
          usps: isPending
            ? (analysisData.usp ? [analysisData.usp] : [])
            : (v.usps || []).map((u: any) => u.label),
          actors: isPending
            ? (analysisData.actors || []).map((a: any) => ({
                id: a.actorId || null,
                name: a.name,
                gender: a.gender,
                region: a.region,
              }))
            : (v.actors as Prisma.VideoActorGetPayload<{ include: { actor: true } }>[]).map((va) => ({
                id: va.actor.id,
                name: va.actor.name,
                gender: va.actor.gender,
                region: va.actor.region,
              })),
          createdAt: v.createdAt,
        };
      })
    );
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch videos" });
  }
});

// GET /api/videos/:id
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const video = await getVideoById(id);
    if (!video) {
      res.status(404).json({ error: "Video not found" });
      return;
    }

    const videoUrl = await getPresignedUrl(video.storageUrl);
    res.status(200).json({
      id: video.id,
      name: video.name,
      description: video.description,
      spokenCopy: video.spokenCopy,
      hook: video.hook,
      body: video.body,
      cta: video.cta,
      duration: video.duration,
      seasonality: video.seasonality,
      usp: (video.usps || []).map((u: any) => u.label).join(", ") || null,
      usps: (video.usps || []).map((u: any) => u.label),
      videoUrl,
      actors: ((video.actors ?? []) as Prisma.VideoActorGetPayload<{ include: { actor: true } }>[]).map((va) => ({
        id: va.actor.id,
        name: va.actor.name,
        gender: va.actor.gender,
        region: va.actor.region,
        confidence: va.confidence,
      })),
      createdAt: video.createdAt,
    });
  } catch (error) {
    console.error("Get video error:", error);
    res.status(500).json({ error: "Failed to fetch video" });
  }
});

export async function triggerAnalysis(
  videoId: string,
  storageUrl: string,
  preSelectedUsp?: string,
  preSelectedActorIds?: string[]
) {
  try {
    const videoUrl = await getPresignedUrl(storageUrl, true);

    // USPs con esempi recenti (few-shot learning per Gemini)
    const usps = await prisma.uSP.findMany({
      include: {
        videos: {
          where: { status: "completed", description: { not: null } },
          orderBy: { createdAt: "desc" },
          take: 3,
          select: { name: true, description: true },
        },
      },
    });
    const uspOptions = usps.map((u) => ({
      label: u.label,
      description: u.description,
      examples: (u.videos || []).map((v) => ({ title: v.name, description: v.description || "" })),
    }));

    // === FASE 1: FACE RECOGNITION — solo cluster detection, NO create attori ===
    let candidates: ActorCandidate[] = [];
    if (!(preSelectedActorIds && preSelectedActorIds.length > 0)) {
      try {
        candidates = await detectActorCandidates(videoUrl, videoId);
      } catch (err) {
        console.warn(`⚠️  Face recognition failed for ${videoId}, proceeding without:`, err);
      }
    }

    // Assegna tempId univoco per ogni candidato (servirà a mappare la risposta di Gemini)
    const candidateRecords = candidates.map((c, i) => ({
      ...c,
      tempId: `cand-${i + 1}`,
    }));

    // Carica le foto dei candidati per passarle a Gemini
    const candidatePhotos: { tempId: string; photoBuffer: Buffer; mimeType: string }[] = [];
    for (const c of candidateRecords) {
      if (!c.photoStorageUrl) continue;
      try {
        const { data, mimeType } = await getFileAsBase64(c.photoStorageUrl);
        candidatePhotos.push({
          tempId: c.tempId,
          photoBuffer: Buffer.from(data, "base64"),
          mimeType,
        });
      } catch (e) {
        console.warn(`⚠️  Could not load candidate photo ${c.photoStorageUrl}`);
      }
    }

    // === FASE 2: GEMINI — description/USP/seasonality + gender/region per i candidati ===
    const partialData: { usp?: string } = {};
    if (preSelectedUsp) partialData.usp = preSelectedUsp;

    const analysis: any = await analyzeVideo(videoUrl, uspOptions, candidatePhotos, partialData);

    // Merge: applica i suggerimenti di Gemini ai candidati
    const candidateAnalysisById = new Map(
      (analysis.candidateAnalysis || []).map((a: any) => [a.tempId, a])
    );
    const enrichedCandidates = candidateRecords.map((c) => {
      const g = candidateAnalysisById.get(c.tempId) as any;
      return {
        tempId: c.tempId,
        actorId: c.actorId,
        isNew: c.isNew,
        photoStorageUrl: c.photoStorageUrl,
        photoIsTempDraft: c.photoIsTempDraft,
        embedding: c.embedding,
        presencePercent: c.presencePercent,
        framesCount: c.framesCount,
        timeRange: c.timeRange,
        matchDistance: c.matchDistance,
        suggestedName: g?.suggestedName || (c.isNew ? "" : ""),
        suggestedGender: g?.gender || null,
        suggestedRegion: g?.region || null,
      };
    });

    // Pre-selezione attori: aggiungi attori "forzati" dall'utente
    if (preSelectedActorIds && preSelectedActorIds.length > 0) {
      const selected = await prisma.actor.findMany({ where: { id: { in: preSelectedActorIds } } });
      for (const a of selected) {
        enrichedCandidates.push({
          tempId: `forced-${a.id}`,
          actorId: a.id,
          isNew: false,
          photoStorageUrl: a.photoUrl || "",
          photoIsTempDraft: false,
          embedding: a.faceEmbedding || [],
          presencePercent: 100,
          framesCount: 0,
          timeRange: { start: 0, end: 0 },
          matchDistance: 0,
          suggestedName: a.name,
          suggestedGender: a.gender as any,
          suggestedRegion: a.region as any,
        });
      }
    }

    // Build final analysisData
    const finalAnalysisData = {
      description: analysis.description,
      spokenCopy: analysis.spokenCopy,
      hook: analysis.hook,
      body: analysis.body,
      cta: analysis.cta,
      usp: analysis.usp,  // backward compat
      usps: analysis.usps || (analysis.usp ? [analysis.usp] : []),
      uspReason: analysis.uspReason,
      seasonality: analysis.seasonality,
      seasonalityReason: analysis.seasonalityReason,
      duration: analysis.duration,
      candidates: enrichedCandidates,
    };

    await updateVideoWithAnalysis(videoId, finalAnalysisData);
    console.log(`✓ Analysis ready for review — video ${videoId}`);
  } catch (error) {
    console.error(`✗ Analysis failed for video ${videoId}:`, error);
    // updateMany con filtro su status=analyzing: se l'utente ha completato
    // manualmente il video nel frattempo, non sovrascrivere a 'analysis_failed'.
    const msg = error instanceof Error ? error.message : String(error);
    await prisma.video.updateMany({
      where: { id: videoId, status: "analyzing" },
      data: { status: "analysis_failed", analysisData: { error: msg } as any },
    });
  }
}

// POST /api/videos/:id/cancel-analysis — interrompi analisi per compilazione manuale
router.post("/:id/cancel-analysis", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    // Cambia lo status SOLO se ancora in analyzing.
    // Lo metto a 'analysis_failed' con errore "Interrotta dall'utente": questo fa sì
    // che updateMany WHERE status='analyzing' nel triggerAnalysis non matcha più, e
    // il risultato finale dell'analisi (succes o fail) viene scartato.
    const result = await prisma.video.updateMany({
      where: { id, status: "analyzing" },
      data: { status: "analysis_failed", analysisData: { error: "Interrotta dall'utente" } as any },
    });
    res.status(200).json({ success: true, changed: result.count });
  } catch (error) {
    console.error("Cancel analysis error:", error);
    res.status(500).json({ error: "Failed to cancel analysis" });
  }
});

// POST /api/videos/:id/retry-analysis
router.post("/:id/retry-analysis", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const video = await prisma.video.findUnique({ where: { id } });
    if (!video) {
      res.status(404).json({ error: "Video not found" });
      return;
    }
    await prisma.video.update({
      where: { id },
      data: { status: "analyzing", analysisData: Prisma.DbNull },
    });
    triggerAnalysis(id, video.storageUrl);
    res.status(200).json({ success: true, status: "analyzing" });
  } catch (error) {
    console.error("Retry analysis error:", error);
    res.status(500).json({ error: "Failed to retry analysis" });
  }
});

export default router;
