// src/lib/cache.ts
// D1-backed cache replacing the filesystem cache used in the original Next.js app.

import type { D1Database } from '@cloudflare/workers-types';

export const getFromCache = async (
  db: D1Database,
  key: string
): Promise<any | null> => {
  try {
    const now = Math.floor(Date.now() / 1000);
    const row = await db
      .prepare('SELECT data FROM cache WHERE key = ? AND expires_at > ?')
      .bind(key, now)
      .first<{ data: string }>();

    if (!row) return null;
    return JSON.parse(row.data);
  } catch {
    return null;
  }
};

export const setInCache = async (
  db: D1Database,
  key: string,
  data: any,
  ttlSeconds: number
): Promise<void> => {
  try {
    // Don't cache empty objects — they indicate a failed / incomplete scrape
    if (
      data !== null &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === 0
    ) {
      console.warn(`[cache] Skipping empty-object write for key "${key}"`);
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + ttlSeconds;
    const serialized = JSON.stringify(data);

    await db
      .prepare(
        `INSERT INTO cache (key, data, created_at, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           data = excluded.data,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .bind(key, serialized, now, expiresAt)
      .run();
  } catch (err) {
    console.error(`[cache] Failed to write key "${key}":`, err);
  }
};

export const deleteFromCache = async (
  db: D1Database,
  key: string
): Promise<void> => {
  await db.prepare('DELETE FROM cache WHERE key = ?').bind(key).run();
};

export const pruneExpiredCache = async (db: D1Database): Promise<number> => {
  const now = Math.floor(Date.now() / 1000);
  const result = await db
    .prepare('DELETE FROM cache WHERE expires_at <= ?')
    .bind(now)
    .run();
  return result.meta.changes ?? 0;
};