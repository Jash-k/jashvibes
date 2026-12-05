import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { buildCatalogue, countCategories, groupMatches } from '@/lib/live/catalogue';
import { isLiveCategoryId } from '@/lib/live/categories';
import { ensureSingleActiveSource, maybeSyncStaleSources, syncSource } from '@/lib/live/sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const gzipAsync = promisify(gzip);

/** Only what a card needs leaves the database. */
const PROJECTION = 'channelId sourceId name altName groupKey logo category tamil url format hidden';

/**
 * The whole catalogue is built once and kept for a few seconds; every model
 * write bumps the version (see lib/catalogVersion.js), so an admin edit is
 * visible on the next request without waiting for the TTL.
 */
const BASE_TTL_MS = Number(process.env.LIVE_CHANNELS_CACHE_TTL_MS || 15_000);
const cacheStore = globalThis.__jashLiveCatalogCache || (globalThis.__jashLiveCatalogCache = { entries: new Map(), version: 0 });
const BASE_KEY = 'public-channels-v2';

const MANUAL_SOURCE = { sourceId: 'manual', label: 'Manual', order: 9999, type: 'manual' };

/** The one source /live is wired to (at most one row). */
async function activeSources() {
  return LiveSource.find({ enabled: true }).sort({ order: 1, label: 1 }).lean();
}

// A source that was just switched on and has never synced would leave /live
// empty, so its first sync is awaited here — capped at 8 s and at most once a
// minute. A slow feed keeps syncing in the background and the next request
// picks the channels up.
const firstSyncState = (globalThis.__jashLiveFirstSync ||= { at: 0 });
const FIRST_SYNC_WAIT_MS = 8_000;

async function loadBase() {
  const hit = cacheStore.entries.get(BASE_KEY);
  if (hit && hit.version === cacheStore.version && Date.now() - hit.at < BASE_TTL_MS) return hit.value;

  await dbConnect();
  let sources = await activeSources();
  if (sources.some((source) => !source.lastSyncAt) && Date.now() - firstSyncState.at > 60_000) {
    firstSyncState.at = Date.now();
    const pending = sources.filter((source) => !source.lastSyncAt).map((source) => syncSource(source).catch(() => null));
    const timer = new Promise((resolve) => { setTimeout(resolve, FIRST_SYNC_WAIT_MS).unref?.(); });
    await Promise.race([Promise.all(pending), timer]);
    sources = await activeSources();
  }
  // Hand-added channels have no LiveSource row; they belong to MANUAL_SOURCE.
  const docs = await LiveChannel.find({ sourceId: { $in: [...sources.map((source) => source.sourceId), MANUAL_SOURCE.sourceId] }, hidden: { $ne: true } })
    .select(PROJECTION).lean();
  const { groups, totalVariants } = buildCatalogue(docs, [...sources, MANUAL_SOURCE]);
  const value = {
    channels: groups,
    totalVariants,
    categories: countCategories(groups),
    sources: [...sources, MANUAL_SOURCE].map((source) => ({
      id: source.sourceId,
      label: source.label,
      order: source.order,
      type: source.type,
      count: source.count || 0,
      lastError: source.lastError || '',
      lastSyncAt: source.lastSyncAt || null,
    })),
    empty: !groups.length,
    generatedAt: new Date().toISOString(),
  };
  cacheStore.entries.set(BASE_KEY, { at: Date.now(), version: cacheStore.version, value });
  return value;
}

/**
 * GET /api/live/channels?scope=tamil|all&category=<id>&q=<text>
 *
 * One card per channel name of the active source, with that channel's streams
 * from the same source as variants, best quality first. Nothing here ever
 * mixes two sources. `scope=tamil` (the default) is the Tamil-centric view;
 * `scope=all` adds the other Indian languages the feed carries.
 *
 * `count` is the number of cards returned and `totalVariants` the number of
 * stream rows behind the whole catalogue, not only the filtered cards.
 */
export async function GET(request) {
  try {
    // An install that predates the single-source rule can have several sources
    // switched on; the first request settles that before anything is read.
    await ensureSingleActiveSource();
    // The "timer": refresh the active source when it has gone stale, in the
    // background.
    void maybeSyncStaleSources();

    const { searchParams } = new URL(request.url);
    const scope = String(searchParams.get('scope') || 'tamil').toLowerCase() === 'all' ? 'all' : 'tamil';
    const categoryParam = String(searchParams.get('category') || '').toLowerCase();
    const category = isLiveCategoryId(categoryParam) ? categoryParam : '';
    const query = String(searchParams.get('q') || '').trim();

    const base = await loadBase();
    let channels = base.channels;
    if (scope === 'tamil') channels = channels.filter((group) => group.tamil);
    if (category) channels = channels.filter((group) => group.categories.includes(category));
    if (query) channels = channels.filter((group) => groupMatches(group, query));

    const body = JSON.stringify({
      ok: true,
      scope,
      category: category || 'all',
      q: query,
      count: channels.length,
      totalVariants: base.totalVariants,
      channels,
      categories: base.categories,
      sources: base.sources,
      needSync: base.empty,
      hint: base.empty ? 'No channels yet. In Admin → TV → Sources, pick the source /live should use and press Sync.' : '',
      generatedAt: base.generatedAt,
    });
    const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', Vary: 'Accept-Encoding' };

    // Dynamic route responses are not compressed by the Next server, and this
    // catalogue is hundreds of kilobytes; gzip it here and keep the result for
    // as long as the base build it came from is current.
    if (/\bgzip\b/i.test(request.headers.get('accept-encoding') || '')) {
      const key = `${BASE_KEY}:gzip:${scope}:${category}:${query}`;
      const hit = cacheStore.entries.get(key);
      const gz = hit && hit.version === cacheStore.version && Date.now() - hit.at < BASE_TTL_MS
        ? hit.value
        : await gzipAsync(body);
      cacheStore.entries.set(key, { at: Date.now(), version: cacheStore.version, value: gz });
      if (cacheStore.entries.size > 24) {
        const oldest = [...cacheStore.entries.entries()].sort((a, b) => a[1].at - b[1].at)[0]?.[0];
        if (oldest) cacheStore.entries.delete(oldest);
      }
      return new NextResponse(gz, { status: 200, headers: { ...headers, 'Content-Encoding': 'gzip' } });
    }
    return new NextResponse(body, { status: 200, headers });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
