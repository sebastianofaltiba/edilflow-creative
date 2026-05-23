/**
 * Settings dell'app: chiave/valore in DB con cache in memoria (TTL 30s).
 * Permette di gestire il META_ACCESS_TOKEN da UI senza toccare il file .env.
 *
 * Ordine di lookup:
 *   1. DB (AppSetting.value se presente)
 *   2. process.env (fallback)
 */
import prisma from "../prisma.js";

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { value: string | null; fetchedAt: number }>();

async function getRaw(key: string): Promise<string | null> {
  const c = cache.get(key);
  if (c && Date.now() - c.fetchedAt < CACHE_TTL_MS) return c.value;
  const row = await prisma.appSetting.findUnique({ where: { key } });
  const value = row?.value || null;
  cache.set(key, { value, fetchedAt: Date.now() });
  return value;
}

function invalidate(key: string) {
  cache.delete(key);
}

/**
 * Ottiene il META_ACCESS_TOKEN: DB se presente, altrimenti env.
 */
export async function getMetaToken(): Promise<string | null> {
  const fromDb = await getRaw("metaAccessToken");
  if (fromDb) return fromDb;
  return process.env.META_ACCESS_TOKEN || null;
}

/**
 * Salva il META_ACCESS_TOKEN in DB (override dell'env).
 */
export async function setMetaToken(token: string): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: "metaAccessToken" },
    update: { value: token },
    create: { key: "metaAccessToken", value: token },
  });
  invalidate("metaAccessToken");
}

/**
 * Rimuove l'override DB del token (torna ad usare quello in env).
 */
export async function clearMetaToken(): Promise<void> {
  await prisma.appSetting.deleteMany({ where: { key: "metaAccessToken" } });
  invalidate("metaAccessToken");
}
