import { S3Client, PutObjectCommand, GetObjectCommand, CopyObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import prisma from "../prisma.js";
import crypto from "crypto";

const s3Client = new S3Client({
  endpoint: process.env.MINIO_ENDPOINT || "http://localhost:9000",
  region: "us-east-1",
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY || "minioadmin",
    secretAccessKey: process.env.MINIO_SECRET_KEY || "minioadmin",
  },
  forcePathStyle: true,
});

const BUCKET = process.env.MINIO_BUCKET || "edilflow-videos";

// Simple hash-based fingerprinting (phase 1)
// In production, use perceptual hashing (pHash) for better duplicate detection
function createFingerprint(fileBuffer: Buffer): string {
  return crypto.createHash("sha256").update(fileBuffer).digest("hex");
}

async function uploadToMinio(
  filename: string,
  fileBuffer: Buffer
): Promise<string> {
  const key = `videos/${Date.now()}-${filename}`;

  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: fileBuffer,
    ContentType: "video/mp4",
  });

  await s3Client.send(command);
  return key;
}

async function checkDuplicate(fingerprint: string) {
  return prisma.video.findUnique({
    where: { fingerprint },
  });
}

async function createVideo(data: {
  name: string;
  fingerprint: string;
  storageUrl: string;
  duration?: number;
}) {
  return prisma.video.create({
    data: {
      ...data,
      duration: data.duration || 0,
    },
  });
}

async function getVideoById(id: string) {
  const v = await prisma.video.findUnique({
    where: { id },
    include: {
      usps: { select: { id: true, label: true }, orderBy: { label: "asc" } },
      actors: { include: { actor: true } },
    },
  });
  if (v?.actors) {
    (v.actors as any[]).sort((a, b) => (a.actor.name || "").localeCompare(b.actor.name || ""));
  }
  return v;
}

async function getPresignedUrl(storageUrl: string, internal = false): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: storageUrl,
  });

  const url = await getSignedUrl(s3Client, command, { expiresIn: 3600 });
  // In production, rewrite internal MinIO URL to go through Nginx /storage/ proxy
  // BUT keep the absolute MinIO URL when `internal` is true (backend-to-backend calls like Gemini/face-recognition)
  const minioEndpoint = process.env.MINIO_ENDPOINT || "http://localhost:9000";
  if (process.env.NODE_ENV === "production" && !internal) {
    return url.replace(minioEndpoint, "/storage");
  }
  return url;
}

async function uploadActorPhoto(
  actorName: string,
  fileBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const ext = mimeType.split("/")[1] || "jpg";
  const key = `actors/${Date.now()}-${actorName.replace(/\s+/g, "_")}.${ext}`;

  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: fileBuffer,
    ContentType: mimeType,
  });

  await s3Client.send(command);
  return key;
}

/**
 * Upload temporaneo in drafts/ — usato per candidate attori non ancora confermati.
 * Verranno spostati in actors/ al confirm o cancellati alla revoca.
 */
async function uploadActorPhotoDraft(
  fileBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const ext = mimeType.split("/")[1] || "jpg";
  const key = `drafts/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: fileBuffer,
    ContentType: mimeType,
  });
  await s3Client.send(command);
  return key;
}

/**
 * "Promuove" un draft photo a actor photo: copia da drafts/ a actors/, restituisce nuova key.
 */
async function promoteDraftToActorPhoto(draftKey: string, actorName: string): Promise<string> {
  const ext = draftKey.split(".").pop() || "jpg";
  const newKey = `actors/${Date.now()}-${actorName.replace(/\s+/g, "_")}.${ext}`;
  await s3Client.send(new CopyObjectCommand({
    Bucket: BUCKET,
    CopySource: `${BUCKET}/${draftKey}`,
    Key: newKey,
  }));
  await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: draftKey }));
  return newKey;
}

async function deleteFile(key: string): Promise<void> {
  try { await s3Client.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key })); } catch { /* ignore */ }
}

async function getFileAsBase64(storageUrl: string): Promise<{ data: string; mimeType: string }> {
  const command = new GetObjectCommand({ Bucket: BUCKET, Key: storageUrl });
  const response = await s3Client.send(command);
  const chunks: Buffer[] = [];
  for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
    chunks.push(Buffer.from(chunk));
  }
  const data = Buffer.concat(chunks).toString("base64");
  const mimeType = response.ContentType || "image/jpeg";
  return { data, mimeType };
}

async function uploadHookVideo(
  hookName: string,
  fileBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const ext = mimeType.split("/")[1] || "mp4";
  const key = `hooks/${Date.now()}-${hookName.replace(/\s+/g, "_")}.${ext}`;
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: fileBuffer,
    ContentType: mimeType,
  });
  await s3Client.send(command);
  return key;
}

export {
  createFingerprint,
  uploadToMinio,
  uploadActorPhoto,
  uploadActorPhotoDraft,
  promoteDraftToActorPhoto,
  deleteFile,
  getFileAsBase64,
  checkDuplicate,
  createVideo,
  getVideoById,
  getPresignedUrl,
  uploadHookVideo,
};
