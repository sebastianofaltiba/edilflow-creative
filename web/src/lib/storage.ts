import type { SupabaseClient } from "@supabase/supabase-js";
import crypto from "crypto";

const BUCKET = "edilflow-videos";

export function createFingerprint(fileBuffer: Buffer): string {
  return crypto.createHash("sha256").update(fileBuffer).digest("hex");
}

export async function uploadToStorage(
  supabase: SupabaseClient,
  path: string,
  fileBuffer: Buffer,
  contentType: string
): Promise<string> {
  const { error } = await supabase.storage.from(BUCKET).upload(path, fileBuffer, { contentType });
  if (error) throw error;
  return path;
}

export async function getSignedStorageUrl(supabase: SupabaseClient, path: string, expiresIn = 3600): Promise<string> {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, expiresIn);
  if (error || !data) throw error || new Error("Impossibile generare URL firmato");
  return data.signedUrl;
}

export async function deleteFromStorage(supabase: SupabaseClient, path: string): Promise<void> {
  try {
    await supabase.storage.from(BUCKET).remove([path]);
  } catch {
    /* ignore */
  }
}

export async function getFileAsBase64(
  supabase: SupabaseClient,
  path: string
): Promise<{ data: string; mimeType: string }> {
  const { data, error } = await supabase.storage.from(BUCKET).download(path);
  if (error || !data) throw error || new Error("File non trovato");
  const buffer = Buffer.from(await data.arrayBuffer());
  return { data: buffer.toString("base64"), mimeType: data.type || "image/jpeg" };
}

export async function uploadActorPhoto(
  supabase: SupabaseClient,
  actorName: string,
  fileBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const ext = mimeType.split("/")[1] || "jpg";
  const path = `actors/${Date.now()}-${actorName.replace(/\s+/g, "_")}.${ext}`;
  return uploadToStorage(supabase, path, fileBuffer, mimeType);
}

export async function uploadActorPhotoDraft(
  supabase: SupabaseClient,
  fileBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const ext = mimeType.split("/")[1] || "jpg";
  const path = `drafts/${Date.now()}-${crypto.randomBytes(6).toString("hex")}.${ext}`;
  return uploadToStorage(supabase, path, fileBuffer, mimeType);
}

export async function promoteDraftToActorPhoto(
  supabase: SupabaseClient,
  draftPath: string,
  actorName: string
): Promise<string> {
  const ext = draftPath.split(".").pop() || "jpg";
  const newPath = `actors/${Date.now()}-${actorName.replace(/\s+/g, "_")}.${ext}`;
  const { error: copyError } = await supabase.storage.from(BUCKET).copy(draftPath, newPath);
  if (copyError) throw copyError;
  await deleteFromStorage(supabase, draftPath);
  return newPath;
}

export async function uploadHookVideo(
  supabase: SupabaseClient,
  hookName: string,
  fileBuffer: Buffer,
  mimeType: string
): Promise<string> {
  const ext = mimeType.split("/")[1] || "mp4";
  const path = `hooks/${Date.now()}-${hookName.replace(/\s+/g, "_")}.${ext}`;
  return uploadToStorage(supabase, path, fileBuffer, mimeType);
}
