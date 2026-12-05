/**
 * lib/live/jioToken.js — current JioTV tokens, on demand.
 *
 * A stored Jio row carries the token its feed had at sync time, and those
 * tokens live about six hours. When a row's token is expired at play time,
 * this module re-reads the Jio feeds that are on and returns the token (and
 * the ClearKey pairs that belong to it) for the same rendition — the same
 * host and path, so this refreshes a stream's token and never changes which
 * stream plays.
 *
 * Nothing here is a health check: a feed that fails to load is skipped, and a
 * rendition that is not in any feed simply has no fresh token.
 */

import dbConnect from '@/lib/db';
import LiveSource from '@/models/LiveSource';
import { safeFetch, readLimitedText } from '@/lib/server/safeFetch';
import { parseFeed } from '@/lib/live/parse';
import { getJioCookieExpiry } from '@/lib/jioPlayback';

const FEED_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const MAX_FEED_BYTES = 24 * 1024 * 1024;
const INDEX_TTL_MS = 5 * 60_000;
const MIN_REBUILD_GAP_MS = 15_000;
const FRESH_FOR_MS = 10 * 60_000;

const JIO_HOST_RX = /(?:jiotv[a-z]*live|nw18live)\.cdn\.jio\.com$/i;

export function isJioCdnUrl(url = '') {
  try {
    return JIO_HOST_RX.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Host + path of a Jio manifest: the same rendition across feeds and tokens. */
export function jioRenditionKey(url = '') {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase()}${parsed.pathname}`;
  } catch {
    return '';
  }
}

const store = (globalThis.__jashJioIndex ||= { at: 0, map: new Map(), building: null });

async function buildIndex() {
  await dbConnect();
  const sources = await LiveSource.find({ enabled: true, jio: true }).sort({ order: 1 }).lean();
  const loaded = await Promise.allSettled(sources.map(async (source) => {
    const response = await safeFetch(source.url, {
      headers: { 'user-agent': FEED_UA, accept: '*/*', ...(source.headers || {}) },
      timeoutMs: 25_000,
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { sourceId: source.sourceId, rows: parseFeed(await readLimitedText(response, MAX_FEED_BYTES), source.type) };
  }));

  const map = new Map();
  for (const result of loaded) {
    if (result.status !== 'fulfilled') continue;
    for (const row of result.value.rows) {
      if (!row.cookie || !isJioCdnUrl(row.url)) continue;
      const key = jioRenditionKey(row.url);
      const expiresAt = getJioCookieExpiry(row.cookie) || 0;
      const current = map.get(key);
      const entry = { cookie: row.cookie, keys: row.keys, expiresAt, sourceId: result.value.sourceId };
      // The newest token wins; a feed that lists the same rendition without
      // keys must not hide the keys another feed has for it.
      if (current && current.expiresAt >= expiresAt) {
        if (!current.keys?.length && row.keys?.length) current.keys = row.keys;
        continue;
      }
      if (!entry.keys?.length && current?.keys?.length) entry.keys = current.keys;
      map.set(key, entry);
    }
  }
  // A feed that failed this time must not cost us tokens that are still good.
  for (const [key, entry] of store.map) {
    if (!map.has(key) && entry.expiresAt > Date.now() + FRESH_FOR_MS) map.set(key, entry);
  }
  store.map = map;
  store.at = Date.now();
  return map;
}

/** The token index, rebuilt at most every 5 minutes (15 s when forced). */
export async function getJioIndex({ force = false } = {}) {
  const age = Date.now() - store.at;
  if (store.map.size && age < (force ? MIN_REBUILD_GAP_MS : INDEX_TTL_MS)) return store.map;
  if (store.building) return store.building;
  store.building = buildIndex()
    .catch((error) => {
      console.error('[live-token] token index refresh failed:', error?.message || error);
      return store.map;
    })
    .finally(() => { store.building = null; });
  return store.building;
}

/**
 * A current token for one Jio URL, or null. A stale or missing hit triggers
 * one forced rebuild before giving up.
 */
export async function lookupJioToken(url = '', { force = false } = {}) {
  const key = jioRenditionKey(url);
  if (!key) return null;
  let index = await getJioIndex({ force });
  let hit = index.get(key);
  if (!hit || hit.expiresAt - Date.now() < FRESH_FOR_MS) {
    index = await getJioIndex({ force: true });
    hit = index.get(key);
  }
  return hit || null;
}
