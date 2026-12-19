import { NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { buildCatalogue, countCategories, groupMatches } from '@/lib/live/catalogue';
import { isLiveCategoryId } from '@/lib/live/categories';
import { ensureDefaultSource, maybeSyncStaleSources, syncSource } from '@/lib/live/sync';
import { MANUAL_SOURCE, clientSources, pickSource } from '@/lib/live/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Only what a card needs leaves the database. */
const PROJECTION = 'channelId sourceId name altName groupKey logo category tamil tvgId url format hidden';

/**
 * The catalogue of one source is built once and kept for a few seconds; every
 * model write bumps the version (see lib/catalogVersion.js), so an admin edit
 * is visible on the next request without waiting for the TTL.
 */
const BASE_TTL_MS = Number(process.env.LIVE_CHANNELS_CACHE_TTL_MS || 15_000);
const cacheStore = globalThis.__jashLiveCatalogCache || (globalThis.__jashLiveCatalogCache = { entries: new Map(), version: 0 });
const BASE_KEY = 'public-channels-v4';

/** Every source that is on, in list order. */
async function enabledSources() {
  return LiveSource.find({ enabled: true }).sort({ order: 1, label: 1 }).lean();
}

// A source that was just added and has never synced would show an empty page,
// so its first sync is awaited here — capped at 8 s and at most once a
// minute. A slow feed keeps syncing in the background and the next request
// picks the channels up.
const firstSyncState = (globalThis.__jashLiveFirstSync ||= { at: 0 });
const FIRST_SYNC_WAIT_MS = 8_000;

async function loadBase(requestedId = '') {
  const key = `${BASE_KEY}:${requestedId}`;
  const hit = cacheStore.entries.get(key);
  if (hit && hit.version === cacheStore.version && Date.now() - hit.at < BASE_TTL_MS) return hit.value;

  await dbConnect();
  let all = await enabledSources();
  let selected = pickSource(all, requestedId);
  if (selected && !selected.lastSyncAt && Date.now() - firstSyncState.at > 60_000) {
    firstSyncState.at = Date.now();
    const timer = new Promise((resolve) => { setTimeout(resolve, FIRST_SYNC_WAIT_MS).unref?.(); });
    await Promise.race([syncSource(selected).catch(() => null), timer]);
    all = await enabledSources();
    selected = pickSource(all, requestedId);
  }
  // One source at a time: a card is that source's view of a channel. Hand-added
  // channels have no LiveSource row and are shown with every source.
  const ids = selected ? [selected.sourceId, MANUAL_SOURCE.sourceId] : [MANUAL_SOURCE.sourceId];
  const docs = await LiveChannel.find({ sourceId: { $in: ids }, hidden: { $ne: true } })
    .select(PROJECTION).lean();
  const { groups, totalVariants } = buildCatalogue(docs, selected ? [selected, MANUAL_SOURCE] : [MANUAL_SOURCE]);
  const value = {
    channels: groups,
    totalVariants,
    categories: countCategories(groups),
    source: selected?.sourceId || '',
    sourceLabel: selected?.label || '',
    defaultSource: all.find((source) => source.isDefault === true)?.sourceId || '',
    sources: clientSources(all),
    empty: !groups.length,
    generatedAt: new Date().toISOString(),
  };
  cacheStore.entries.set(key, { at: Date.now(), version: cacheStore.version, value });
  return value;
}

/**
 * GET /api/live/channels?scope=tamil|all&category=<id>&q=<text>&source=<id>
 *
 * One card per channel name of ONE source, with that channel's streams from
 * the same source as variants, best quality first. Nothing here ever mixes
 * two sources: `source` is the viewer's own choice (the page's switcher), and
 * a request that names none — or one that is off — gets the default source.
 * `scope=tamil` (the default) is the Tamil-centric view; `scope=all` adds the
 * other Indian languages the feed carries.
 *
 * `count` is the number of cards returned and `totalVariants` the number of
 * stream rows behind this source's catalogue, not only the filtered cards.
 */
export async function GET(request) {
  try {
    // An install that predates the all-sources rule has one source on and no
    // default; the first request settles that before anything is read.
    await ensureDefaultSource();
    // The "timer": refresh the sources that have gone stale, in the background.
    void maybeSyncStaleSources();

    const { searchParams } = new URL(request.url);
    const scope = String(searchParams.get('scope') || 'tamil').toLowerCase() === 'all' ? 'all' : 'tamil';
    const categoryParam = String(searchParams.get('category') || '').toLowerCase();
    const category = isLiveCategoryId(categoryParam) ? categoryParam : '';
    const query = String(searchParams.get('q') || '').trim();
    const requested = String(searchParams.get('source') || '').trim();

    const base = await loadBase(requested);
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
      source: base.source,
      sourceLabel: base.sourceLabel,
      defaultSource: base.defaultSource,
      sources: base.sources,
      needSync: base.empty,
      hint: base.empty
        ? (base.source
          ? `No channels yet from “${base.sourceLabel}”. In Admin → TV → Sources, press Sync on it.`
          : 'No channels yet. In Admin → TV → Sources, add a source and press Sync.')
        : '',
      generatedAt: base.generatedAt,
    });
    /* No hand-rolled gzip here. This route used to compress the body itself and set
     * `Content-Encoding: gzip`, and the Next server's compression middleware — which
     * chooses on Content-Type alone and never looks at an existing Content-Encoding —
     * compressed it a second time. The browser decompressed once, as the header said, and
     * the Live page got a body that was still gzip: `Unexpected token '\u001f'`, surfaced
     * as "Couldn't load live channels". The comment that used to sit here claimed dynamic
     * route responses are not compressed by the server; the measured wire said otherwise.
     * Compression is the server's job, and it does it. */
    // generatedAt changes when the server cache is rebuilt, even if the catalogue did not.
    const stableBody = body.replace(/,\"generatedAt\":\"[^\"]*\"}$/, '}');
    const etag = `W/"${createHash('sha1').update(stableBody).digest('hex').slice(0, 20)}"`;
    const headers = { 'Cache-Control': 'private, no-store', ETag: etag, Vary: 'Accept-Encoding' };
    if (request.headers.get('if-none-match') === etag) return new NextResponse(null, { status: 304, headers });
    return new NextResponse(body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
