import crypto from "crypto";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import ffmpegPath from "ffmpeg-static";
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeVideoFaceCentroids, euclideanDistance } from "./face-recognition";

const AUDIO_SKIP_SECONDS = 10;
const AUDIO_TAIL_SECONDS = 10;
const FACE_MATCH_DISTANCE = 0.45;
const FACE_CONFIDENCE_FLOOR = 0.55;

export type MatchSource = "fingerprint" | "audioFingerprint" | "audioFingerprintTail" | "faceSignature" | "none";

export interface DuplicateMatch {
  videoId: string;
  videoName: string;
  source: MatchSource;
  confidence: number;
}

async function extractAndHashAudio(videoBuffer: Buffer, ffmpegSegmentArgs: string[]): Promise<string | null> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "audio-fp-"));
  try {
    const videoPath = path.join(tmpDir, "video.mp4");
    const audioPath = path.join(tmpDir, "audio.pcm");
    fs.writeFileSync(videoPath, videoBuffer);
    await new Promise<void>((resolve, reject) => {
      const p = spawn(
        ffmpegPath as unknown as string,
        [...ffmpegSegmentArgs, "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-y", audioPath],
        { stdio: ["ignore", "ignore", "pipe"] }
      );
      let stderr = "";
      p.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      p.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg audio extraction failed (code ${code}): ${stderr.slice(-200)}`));
      });
    });
    if (!fs.existsSync(audioPath)) return null;
    const audioBuffer = fs.readFileSync(audioPath);
    if (audioBuffer.length === 0) return null;
    return crypto.createHash("sha256").update(audioBuffer).digest("hex");
  } catch (e) {
    console.warn("audio extract failed:", e instanceof Error ? e.message : e);
    return null;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function computeAudioFingerprint(videoBuffer: Buffer): Promise<string | null> {
  return extractAndHashAudio(videoBuffer, ["-ss", String(AUDIO_SKIP_SECONDS)]);
}

export async function computeAudioFingerprintTail(videoBuffer: Buffer): Promise<string | null> {
  return extractAndHashAudio(videoBuffer, ["-sseof", `-${AUDIO_TAIL_SECONDS}`]);
}

export async function findDuplicateVideo(
  supabase: SupabaseClient,
  byteFingerprint: string,
  videoBuffer: Buffer
): Promise<DuplicateMatch | null> {
  const { data: byByte } = await supabase.from("videos").select("id, name").eq("fingerprint", byteFingerprint).maybeSingle();
  if (byByte) {
    return { videoId: byByte.id, videoName: byByte.name, source: "fingerprint", confidence: 1.0 };
  }

  const audioFp = await computeAudioFingerprint(videoBuffer);
  if (audioFp) {
    const { data: byAudio } = await supabase.from("videos").select("id, name").eq("audio_fingerprint", audioFp).maybeSingle();
    if (byAudio) {
      return { videoId: byAudio.id, videoName: byAudio.name, source: "audioFingerprint", confidence: 0.98 };
    }
  }

  const audioFpTail = await computeAudioFingerprintTail(videoBuffer);
  if (audioFpTail) {
    const { data: byAudioTail } = await supabase.from("videos").select("id, name").eq("audio_fingerprint_tail", audioFpTail).maybeSingle();
    if (byAudioTail) {
      return { videoId: byAudioTail.id, videoName: byAudioTail.name, source: "audioFingerprintTail", confidence: 0.95 };
    }
  }

  let face: { centroids: number[][]; count: number; durationSec: number };
  try {
    face = await computeVideoFaceCentroids(videoBuffer);
  } catch (e) {
    console.warn("computeVideoFaceCentroids failed:", e instanceof Error ? e.message : e);
    return null;
  }
  if (face.count === 0) return null;

  const { data: candidates } = await supabase
    .from("videos")
    .select("id, name, face_signature, face_signatures, duration")
    .eq("face_count", face.count);

  let best: { videoId: string; videoName: string; confidence: number } | null = null;
  for (const cand of candidates || []) {
    const candCentroids: number[][] = Array.isArray(cand.face_signatures)
      ? (cand.face_signatures as unknown as number[][])
      : cand.face_signature && cand.face_signature.length > 0
        ? [cand.face_signature]
        : [];
    if (candCentroids.length !== face.count) continue;

    let totalScore = 0;
    let matched = 0;
    for (const c1 of face.centroids) {
      let bestDist = Infinity;
      for (const c2 of candCentroids) {
        const d = euclideanDistance(c1, c2);
        if (d < bestDist) bestDist = d;
      }
      if (bestDist < FACE_MATCH_DISTANCE) {
        matched += 1;
        totalScore += 1 - bestDist / FACE_MATCH_DISTANCE;
      }
    }
    if (matched < face.count) continue;

    const avgConfidence = totalScore / face.count;
    if (!best || avgConfidence > best.confidence) {
      best = { videoId: cand.id, videoName: cand.name, confidence: avgConfidence };
    }
  }

  if (best && best.confidence >= FACE_CONFIDENCE_FLOOR) {
    return { ...best, source: "faceSignature" };
  }
  return null;
}

export async function computeAllSignatures(videoBuffer: Buffer): Promise<{
  audioFingerprint: string | null;
  audioFingerprintTail: string | null;
  faceSignature: number[];
  faceSignatures: number[][];
  faceCount: number;
  durationSec: number;
}> {
  const [audioFingerprint, audioFingerprintTail] = await Promise.all([
    computeAudioFingerprint(videoBuffer),
    computeAudioFingerprintTail(videoBuffer),
  ]);
  let face = { centroids: [] as number[][], count: 0, durationSec: 0 };
  try {
    face = await computeVideoFaceCentroids(videoBuffer);
  } catch (e) {
    console.warn("computeAllSignatures: face skipped:", e instanceof Error ? e.message : e);
  }
  return {
    audioFingerprint,
    audioFingerprintTail,
    faceSignature: face.centroids[0] || [],
    faceSignatures: face.centroids,
    faceCount: face.count,
    durationSec: Math.round(face.durationSec),
  };
}
