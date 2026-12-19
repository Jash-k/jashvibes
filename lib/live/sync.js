/**
 * lib/live/sync.js — pull a feed into `livechannels`.
 *
 * The rules that make this safe to run on a timer, unattended:
 *
 *   • A failed fetch NEVER removes anything. It only writes `lastError` on the
 *     source; every channel the source ever produced stays playable.
 *   • Rows are upserted by a hash of source + canonical URL, so a renamed
 *     channel or a rolled CDN token updates the existing row instead of
 *     creating a duplicate.
 *   • Rows are deleted only after a successful fetch, and only the ones the
 *     feed no longer lists — and not at all when the feed suddenly shrank to
 *     less than half its size (that is a broken feed, not a real change).
 *   • Fields the admin edited (`edited.*`) are never overwritten by a sync.
 */

import crypto from 'node:crypto';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { getSetting, setSetting } from '@/models/Setting';
import { safeFetch, readLimitedText } from '@/lib/server/safeFetch';
import { parseFeed } from '@/lib/live/parse';
import { classifyCategory, isTamilChannel, normalizeChannelName } from '@/lib/live/categories';
import { SEED_SOURCES, DEFAULT_SOURCE_ID } from '@/lib/live/seedSources';
import { isJioCdnUrl } from '@/lib/live/jioToken';

const FEED_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const MAX_FEED_BYTES = 24 * 1024 * 1024;
const SEEDED_KEY = 'live_seeded_at';
const NOTES_KEY = 'live_source_notes_at';
const ALL_ON_KEY = 'live_all_sources_at';
const REMOVED_KEY = 'live_removed_sources_at';

/** Feeds the owner removed on 2026-12-05: JioTV+ Mobile and JioTV+ Web. */
export const REMOVED_SOURCE_IDS = ['jio-mobile', 'jio-web'];

/** One row per source + canonical URL. */
export function channelIdFor(sourceId = '', url = '') {
  return `${sourceId}-${crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 16)}`;
}

/** What a sync stores for one feed row (shared with the manual-channel route). */
export function deriveChannelFields(row = {}, tamilMode = '') {
  const tamil = tamilMode === 'hint' ? true : isTamilChannel(row);
  return {
    tamil,
    category: classifyCategory(row),
    groupKey: normalizeChannelName(row.name),
  };
}

/**
 * Feed rows → what a sync stores: category, Tamil flag and grouping key, with
 * the source's Tamil mode applied. A Jio DASH stream with no ClearKey pair
 * cannot be decrypted by this player, so it is not stored at all.
 */
export function prepareEntries(rows = [], source = {}) {
  const mode = source.tamil || '';
  const entries = [];
  for (const row of rows) {
    const fields = deriveChannelFields(row, mode);
    if (mode === 'filter' && !fields.tamil) continue;
    if (row.format === 'dash' && !row.keys?.length && !row.licenseUrl && isJioCdnUrl(row.url)) continue;
    entries.push({ ...row, ...fields });
  }
  return entries;
}

// This provider serves a web page to the desktop-browser UA, but a playlist to
// generic player UAs. Scope the workaround to the exact host; source headers
// supplied by the admin still take precedence below.
export function feedUserAgent(url = '') {
  try { if (new URL(url).hostname.toLowerCase() === 'sflex.fun') return 'Mozilla/5.0'; } catch {}
  return FEED_UA;
}

async function fetchFeed(source) {
  const response = await safeFetch(source.url, {
    headers: { 'user-agent': feedUserAgent(source.url), accept: '*/*', ...(source.headers || {}) },
    timeoutMs: 30_000,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Feed answered HTTP ${response.status}`);
  return readLimitedText(response, MAX_FEED_BYTES);
}

const inFlight = new Map();

/** Sync one source. Concurrent calls for the same source share one run. */
export function syncSource(source) {
  const sourceId = source?.sourceId || '';
  if (!sourceId) return Promise.resolve({ ok: false, sourceId: '', error: 'Source has no id' });
  const running = inFlight.get(sourceId);
  if (running) return running;
  const job = runSync(source).finally(() => inFlight.delete(sourceId));
  inFlight.set(sourceId, job);
  return job;
}

async function runSync(source) {
  const sourceId = source.sourceId;
  const startedAt = new Date();
  let entries;
  try {
    const text = await fetchFeed(source);
    entries = prepareEntries(parseFeed(text, source.type), source);
    if (!entries.length) throw new Error('Feed contained no playable channels');
  } catch (error) {
    const message = error?.message || 'Sync failed';
    await LiveSource.updateOne({ sourceId }, { $set: { lastError: message } });
    return { ok: false, sourceId, error: message };
  }

  const previous = await LiveChannel.countDocuments({ sourceId });
  const ids = entries.map((entry) => channelIdFor(sourceId, entry.url));

  const upsert = await LiveChannel.bulkWrite(entries.map((entry, index) => ({
    updateOne: {
      filter: { channelId: ids[index] },
      update: {
        $set: {
          sourceId,
          url: entry.url,
          format: entry.format,
          cookie: entry.cookie,
          keys: entry.keys,
          licenseUrl: entry.licenseUrl,
          licenseType: entry.licenseType,
          userAgent: entry.userAgent,
          referer: entry.referer,
          headers: entry.headers,
          group: entry.group,
          language: entry.language,
          region: entry.region,
          tvgId: entry.tvgId,
          lastSeenAt: startedAt,
        },
        $setOnInsert: {
          name: entry.name,
          altName: entry.altName,
          logo: entry.logo,
          category: entry.category,
          tamil: entry.tamil,
          groupKey: entry.groupKey,
          hidden: false,
          edited: { name: false, logo: false, category: false, tamil: false },
        },
      },
      upsert: true,
    },
  })), { ordered: false });

  // Feed-owned display fields follow the feed until the admin edits them.
  const refresh = (filter, fields) => LiveChannel.bulkWrite(entries.map((entry, index) => ({
    updateOne: { filter: { channelId: ids[index], ...filter }, update: { $set: fields(entry) } },
  })), { ordered: false });
  await refresh({ 'edited.name': { $ne: true } }, (entry) => ({ name: entry.name, altName: entry.altName, groupKey: entry.groupKey }));
  await refresh({ 'edited.logo': { $ne: true } }, (entry) => ({ logo: entry.logo }));
  await refresh({ 'edited.category': { $ne: true } }, (entry) => ({ category: entry.category }));
  await refresh({ 'edited.tamil': { $ne: true } }, (entry) => ({ tamil: entry.tamil }));

  let removed = 0;
  let warning = '';
  if (previous >= 20 && entries.length < previous * 0.5) {
    warning = `Feed shrank from ${previous} to ${entries.length} channels, so existing channels were kept. Check the feed, then sync again.`;
  } else {
    const gone = await LiveChannel.deleteMany({ sourceId, lastSeenAt: { $lt: startedAt } });
    removed = gone.deletedCount || 0;
  }

  const count = await LiveChannel.countDocuments({ sourceId });
  await LiveSource.updateOne({ sourceId }, { $set: { count, lastSyncAt: new Date(), lastError: warning } });
  return {
    ok: true,
    sourceId,
    fetched: entries.length,
    added: upsert.upsertedCount || 0,
    removed,
    stored: count,
    warning,
  };
}

/** Sync one source by id, or every source that is on. */
export async function syncSources({ sourceId = '' } = {}) {
  await dbConnect();
  const sources = await LiveSource.find(sourceId ? { sourceId } : { enabled: true }).sort({ order: 1, label: 1 }).lean();
  if (!sources.length) {
    return [{ ok: false, sourceId, error: sourceId ? 'Source not found' : 'No source is on' }];
  }
  const results = [];
  // Sequential: one feed in memory at a time, and a slow host cannot starve the rest.
  for (const source of sources) results.push(await syncSource(source));
  return results;
}

/** How often a source may go unsynced. 0 disables the timer. */
export function syncIntervalMinutes() {
  const raw = Number(process.env.LIVE_SYNC_MINUTES ?? 30);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.max(5, Math.min(720, raw));
}

/**
 * Add the seed sources that are missing. Existing rows are never touched.
 * Every seed arrives on; `DEFAULT_SOURCE_ID` is the one /live opens with.
 */
export async function seedDefaultSources() {
  await dbConnect();
  let added = 0;
  for (const seed of SEED_SOURCES) {
    const result = await LiveSource.updateOne(
      { sourceId: seed.sourceId },
      { $setOnInsert: { ...seed, enabled: true, isDefault: seed.sourceId === DEFAULT_SOURCE_ID } },
      { upsert: true },
    );
    added += result.upsertedCount || 0;
  }
  await setSetting(SEEDED_KEY, new Date().toISOString());
  return { added };
}

/**
 * One-time: give the seeded sources the description that was added to
 * `SEED_SOURCES` after they were first written. Only a row that still has the
 * seed's URL and no note is touched, and the setting records that it ran, so
 * a note the admin later clears stays cleared.
 */
async function backfillSeedNotes() {
  if (await getSetting(NOTES_KEY, null)) return;
  for (const seed of SEED_SOURCES) {
    if (!seed.note) continue;
    await LiveSource.updateOne(
      { sourceId: seed.sourceId, url: seed.url, $or: [{ note: '' }, { note: null }, { note: { $exists: false } }] },
      { $set: { note: seed.note } },
    );
  }
  await setSetting(NOTES_KEY, new Date().toISOString());
}

/**
 * Every source is on and one of them is the default /live opens with.
 *
 * An install that predates that rule has exactly one source switched on and no
 * default: the first call switches them all on (once, recorded in settings, so
 * a source the admin turns off later stays off) and marks the source that was
 * active as the default. From then on the admin API keeps the rule, so this is
 * checked at most once a minute and normally finds nothing to do.
 */
const defaultState = (globalThis.__jashLiveDefaultSource ||= { checkedAt: 0 });

/**
 * An install that still has a removed feed drops it, and its rows, once —
 * before "every source is on" would switch it back on and sync it again.
 */
export async function dropRemovedSources() {
  if (await getSetting(REMOVED_KEY, null)) return 0;
  const found = await LiveSource.find({ sourceId: { $in: REMOVED_SOURCE_IDS } }).select('sourceId').lean();
  let rows = 0;
  if (found.length) {
    const ids = found.map((doc) => doc.sourceId);
    rows = (await LiveChannel.deleteMany({ sourceId: { $in: ids } })).deletedCount || 0;
    await LiveSource.deleteMany({ sourceId: { $in: ids } }); // the model's post hook drops the catalogue cache
    console.log(`[live-sources] removed ${ids.join(', ')} and ${rows} channel rows`);
  }
  await setSetting(REMOVED_KEY, new Date().toISOString());
  return rows;
}

export async function ensureDefaultSource() {
  if (Date.now() - defaultState.checkedAt < 60_000) return;
  defaultState.checkedAt = Date.now();
  try {
    await dbConnect();
    await dropRemovedSources();
    if (!(await getSetting(ALL_ON_KEY, null))) {
      await LiveSource.updateMany({ enabled: false }, { $set: { enabled: true } });
      await setSetting(ALL_ON_KEY, new Date().toISOString());
    }
    const defaults = await LiveSource.find({ isDefault: true }).sort({ order: 1, label: 1 }).select('sourceId').lean();
    if (defaults.length > 1) {
      const keep = defaults[0].sourceId;
      await LiveSource.updateMany({ sourceId: { $ne: keep }, isDefault: true }, { $set: { isDefault: false } });
    } else if (!defaults.length) {
      // The source the old single-source rule had active is the first one on.
      const first = await LiveSource.find({ enabled: true }).sort({ order: 1, label: 1 }).select('sourceId').lean();
      if (first[0]) await LiveSource.updateOne({ sourceId: first[0].sourceId }, { $set: { isDefault: true } });
    }
    // A default that was turned off cannot be shown: turn it back on.
    await LiveSource.updateOne({ isDefault: true, enabled: false }, { $set: { enabled: true } });
    await backfillSeedNotes();
  } catch (error) {
    console.error('[live-sources] default-source check failed:', error?.message || error);
  }
}

/**
 * The "timer": called by the catalogue route on ordinary traffic. Once a
 * minute at most it checks for sources whose last sync is older than
 * LIVE_SYNC_MINUTES and refreshes them in the background. No scheduler
 * process, nothing to keep alive — if nobody visits, nothing needs refreshing.
 */
const state = (globalThis.__jashLiveSync ||= { running: false, lastCheckAt: 0 });

export async function maybeSyncStaleSources() {
  if (state.running || Date.now() - state.lastCheckAt < 60_000) return;
  state.running = true;
  state.lastCheckAt = Date.now();
  try {
    await dbConnect();
    const total = await LiveSource.countDocuments();
    if (!total) {
      // A brand-new install: seed once, then never again (so an admin who
      // deliberately empties the list is not fought by the app).
      const seeded = await getSetting(SEEDED_KEY, null);
      if (!seeded) await seedDefaultSources();
      return;
    }
    const minutes = syncIntervalMinutes();
    if (!minutes) return;
    const cutoff = new Date(Date.now() - minutes * 60_000);
    const stale = await LiveSource.find({
      enabled: true,
      $or: [{ lastSyncAt: null }, { lastSyncAt: { $lt: cutoff } }],
    }).sort({ order: 1 }).lean();
    for (const source of stale) await syncSource(source);
  } catch (error) {
    console.error('[live-sync] background pass failed:', error?.message || error);
  } finally {
    state.running = false;
  }
}
