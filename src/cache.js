// Persistent JSON disk cache (refreshed only on demand).
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

function fileNameFor(key) {
  const safe = String(key)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const hash = crypto.createHash('sha1').update(String(key)).digest('hex').slice(0, 10);
  return `${safe || 'entry'}-${hash}.json`;
}

export function createDiskCache(dir) {
  const mem = new Map();
  let dirReady = null;
  const ensureDir = () => (dirReady ??= mkdir(dir, { recursive: true }));

  async function get(key) {
    if (mem.has(key)) return mem.get(key);
    try {
      const raw = await readFile(path.join(dir, fileNameFor(key)), 'utf8');
      const entry = JSON.parse(raw);
      if (entry && 'value' in entry) {
        mem.set(key, entry);
        return entry;
      }
    } catch {
      // Cache miss or corrupted file.
    }
    return null;
  }

  async function set(key, value) {
    const entry = { key, at: Date.now(), value };
    mem.set(key, entry);
    await ensureDir();
    await writeFile(path.join(dir, fileNameFor(key)), JSON.stringify(entry), 'utf8');
    return entry;
  }

  async function del(key) {
    mem.delete(key);
    try {
      await unlink(path.join(dir, fileNameFor(key)));
    } catch {
      // Ignore if not on disk.
    }
  }

  /**
   * Returns cached data if available (no TTL expiry — refreshes only when `refresh: true`).
   */
  async function getOrFetch(key, fn, { refresh = false } = {}) {
    if (!refresh) {
      const hit = await get(key);
      if (hit) return { value: hit.value, cached: true, cachedAt: hit.at };
    }
    const value = await fn();
    const entry = await set(key, value);
    return { value, cached: false, cachedAt: entry.at };
  }

  return { get, set, del, getOrFetch };
}

/**
 * Zero-dependency Upstash / Vercel KV REST cache (same interface as createDiskCache).
 * Uses `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` + `KV_REST_API_TOKEN`).
 */
export function createRestRedisCache({ url, token, prefix = 'raidin:', fetchImpl = fetch } = {}) {
  const base = String(url ?? '').replace(/\/+$/, '');
  const mem = new Map();

  async function cmd(args) {
    const res = await fetchImpl(base, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (!res.ok) throw new Error(`Redis REST error (${res.status})`);
    const json = await res.json();
    return json.result;
  }

  async function get(key) {
    if (mem.has(key)) return mem.get(key);
    try {
      const raw = await cmd(['GET', prefix + key]);
      if (!raw) return null;
      const entry = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (entry && 'value' in entry) {
        mem.set(key, entry);
        return entry;
      }
    } catch {
      // Treat Redis read errors as cache miss so requests still work.
    }
    return null;
  }

  async function set(key, value) {
    const entry = { key, at: Date.now(), value };
    mem.set(key, entry);
    try {
      await cmd(['SET', prefix + key, JSON.stringify(entry)]);
    } catch {
      // Non-fatal: in-memory cache still holds the entry for this invocation.
    }
    return entry;
  }

  async function del(key) {
    mem.delete(key);
    try {
      await cmd(['DEL', prefix + key]);
    } catch {
      // Ignore.
    }
  }

  async function getOrFetch(key, fn, { refresh = false } = {}) {
    if (!refresh) {
      const hit = await get(key);
      if (hit) return { value: hit.value, cached: true, cachedAt: hit.at };
    }
    const value = await fn();
    const entry = await set(key, value);
    return { value, cached: false, cachedAt: entry.at };
  }

  return { get, set, del, getOrFetch };
}

/**
 * Picks Upstash/Vercel KV REST cache if configured, otherwise disk cache
 * (using `/tmp/raid-in-cache` on serverless environments like Vercel).
 */
export function createDefaultCache({ dir, env = process.env } = {}) {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (url && token) return createRestRedisCache({ url, token });
  const fallbackDir = env.VERCEL ? '/tmp/raid-in-cache' : dir;
  return createDiskCache(fallbackDir);
}
