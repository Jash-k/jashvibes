import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { lyricRequestMetadata, LYRICS_MATCH_VERSION } from '@/lib/lyricsMatch';
import { lookupLyrics } from '@/lib/lyricsEngine';
import { parseTtml } from '@/lib/lyricsSources';
import { detectScript, SCRIPT_LABEL } from '@/lib/lyricsLang';
import { WIRED_LYRICS_SOURCES } from '@/lib/musicSources';
import { readLyricsOverride, readLyricsCache, writeLyricsCache, saveLyricsOverride, deleteLyricsOverride, lyricsSongKey } from '@/lib/lyricsStore';
import { recordAction } from '@/lib/adminAudit';
import LyricsOverride from '@/models/LyricsOverride';
import { verifyRequestToken } from '@/lib/serverAuth';

/*
 * GET /api/music/lyrics — one song, every source, one answer. POST — choose a record by hand.
 *
 * WHAT CHANGED AND WHY
 *
 * Before this round LRCLIB was the only provider, and the single score that picked a record had no
 * idea what language it was in. LRCLIB files one Tamil song three ways — Tamil script, romanised
 * Tamil ("Vaaththi coming oththae") and English translations — so the stage showed whichever row
 * happened to win, which is what "sometimes it works, sometimes it does not" looked like. See
 * docs/lyrics-pipeline.md for the old flow and the measurements that condemned it.
 *
 * Now the lookup is BitChord's, ported: every source is asked at once and their answers are taken
 * in rank order (`lib/lyricsEngine.js`). The owner's rule is explicit —
 *
 *   1. the right recording (a different song is never shown, whatever its timing),
 *   2. word timing beats line timing beats none,
 *   3. and between equals: Tamil script, then romanised Tamil, then English.
 *
 * The sources, each proven live against *Vaathi Coming* on 2026-12-05:
 *
 *   lrcred        lrc.red         Apple TTML by ISRC  — Tamil script, word timing, 0.4 s
 *   betterlyrics  boidu.dev       the same TTML, a second host (no `al` param: it 401s)
 *   lrclib         lrclib.net     line timing, Tamil script, always up
 *   kugou          kugou.com      whole lines, for the songs nothing else files
 *   youtube        YouTube Music  the track's own lyrics tab, plain Tamil script
 *
 * WHAT IS KEPT FROM THE OLD ROUTE
 *
 * Everything the rest of the app already depends on: the saved/pinned choice wins before any
 * provider is asked; `?candidates=1` still answers the panel's one request (current record + every
 * record found, this song's first); `?force=1` and `?reload=1` still mean "look again"; a provider
 * outage is retryable and is never stored as "this song has no lyrics"; a song looked up once is
 * remembered in memory for 15 minutes and in MongoDB for 90 days (a miss for 12 hours); two callers
 * asking for the same song share the one lookup; POST choose/clear still pins text through the same
 * store the admin panel writes, with an audit row.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BUNDLE_TTL_MS = 15 * 60 * 1000;
const BUNDLE_LIMIT = 120;
const NO_STORE = { 'Cache-Control': 'no-store' };
const json = (data, status = 200) => NextResponse.json(data, { status, headers: NO_STORE });

function normalize(value = '') {
  return String(value || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

function previewLines(text = '', limit = 3) {
  return String(text || '').split(/\r?\n/)
    .map((line) => line.replace(/^\s*\[[^\]]+\]\s*/g, '').trim()).filter(Boolean).slice(0, limit);
}
function lineCount(text = '') {
  return String(text || '').split(/\r?\n/)
    .map((line) => line.replace(/^\s*\[[^\]]+\]\s*/g, '').trim()).filter(Boolean).length;
}

/* ── memory: the same answer for the same song, twice ─────────────────────── */

const bundles = new Map();
const pending = new Map();

function readBundle(key) {
  const entry = key ? bundles.get(key) : null;
  if (!entry) return null;
  if (Date.now() - entry.at > BUNDLE_TTL_MS) { bundles.delete(key); return null; }
  return entry;
}

function writeBundle(key, entry) {
  if (!key) return;
  if (bundles.size >= BUNDLE_LIMIT) bundles.delete(bundles.keys().next().value);
  bundles.set(key, { at: Date.now(), ...entry });
}

/**
 * The stage's answer and the panel's list are one lookup.
 *
 * A record chosen by hand (POST choose) is stored as an override, not here, so it wins even when
 * the sources would answer differently; what is cached is only what the automatic lookup found.
 */
async function resolveBundle({ song, title, artist, album, duration, exclude = '', skipCache = false, skipMemory = false }) {
  const key = lyricsSongKey(song);
  // Rejection-scoped requests must never reuse or replace unfiltered answers.
  if (exclude) { skipCache = true; skipMemory = true; }
  if (!skipMemory) {
    const memory = readBundle(key);
    if (memory) return { ...memory, cached: true };
  }
  if (!skipCache && key) {
    const stored = await readLyricsCache(song).catch(() => null);
    // A miss recorded during an outage is not a fact about the song: it is ignored and asked again.
    const poisoned = stored?.status === 'none' && stored.reason === 'provider-error';
    if (stored && !poisoned) {
      const entry = {
        result: stored.status === 'ok' ? (stored.payload || null) : null,
        list: Array.isArray(stored.list) ? stored.list : [],
        autoId: String(stored.autoId || ''),
        reason: stored.status === 'ok' ? null : (stored.reason || 'not-in-catalogue'),
        failures: [],
      };
      writeBundle(key, entry);
      return { ...entry, cached: true };
    }
  }
  if (key && !skipCache && !skipMemory && pending.has(key)) return pending.get(key);
  const work = (async () => {
    const looked = await lookupLyrics({ title, artist, album, duration, exclude: String(exclude).split(',').filter(Boolean) });
    const entry = {
      result: looked.chosen ? mapResult(looked.chosen, looked.info) : null,
      list: looked.records.map((record) => ({
        ...listRow(record, looked.wanted, looked.chosen),
      })),
      autoId: looked.chosen ? recordKey(looked.chosen) : '',
      reason: looked.reason,
      failures: looked.failures,
      ms: looked.ms,
    };
    // Only a real answer is remembered, and a "nothing" is only a verdict when every source
    // actually answered: a lookup where one source timed out says nothing about the song, and
    // caching it (even for the 12-hour miss window) is the "works sometimes" bug in slow motion.
    const complete = !(looked.failures || []).some((item) => item.outcome === 'error');
    if (!exclude && complete && (entry.result || entry.list.length)) {
      writeBundle(key, entry);
      writeLyricsCache(song, {
        status: entry.result ? 'ok' : 'none', payload: entry.result, reason: entry.reason || '',
        list: entry.list, autoId: entry.autoId,
      });
    }
    return { ...entry, cached: false };
  })().finally(() => { if (key && pending.get(key) === work) pending.delete(key); });
  if (key && !skipCache && !skipMemory) pending.set(key, work);
  return work;
}

/** A record's stable id across sources: `<source>:<record>` — LRCLIB has numeric ids, lrc.red an ISRC. */
const recordKey = (record = {}) => `${record.source}:${record.recordId || record.isrc || ''}`;

function mapResult(record, info) {
  const words = Array.isArray(record.words) ? record.words : [];
  return {
    lyrics: record.plainLyrics || record.syncedLyrics || '',
    plainLyrics: record.plainLyrics || '',
    syncedLyrics: record.syncedLyrics || '',
    instrumental: Boolean(record.instrumental),
    source: record.source,
    sourceUrl: record.sourceUrl || '',
    // The extra this round exists for: word timing, which the stage can highlight per syllable.
    words: words.length ? words : undefined,
    wordTimed: Boolean(record.wordTimed),
    language: { script: record.script || '', label: SCRIPT_LABEL[record.script] || '', declared: record.lang || '' },
    info,
    matched: {
      id: recordKey(record),
      trackName: record.title || '',
      artistName: record.artist || '',
      albumName: record.album || '',
      duration: record.duration || 0,
      score: record.score || 0,
      source: record.source,
      script: record.script || '',
      timing: record.wordTimed ? 'word' : record.synced ? 'line' : 'none',
    },
    matchVersion: LYRICS_MATCH_VERSION,
  };
}

function listRow(record, wanted = {}, chosen = null) {
  return {
    id: recordKey(record),
    source: record.source,
    title: normalize(record.title || ''),
    artist: normalize(record.artist || ''),
    album: normalize(record.album || ''),
    duration: Number(record.duration) || 0,
    synced: Boolean(record.synced),
    wordTimed: Boolean(record.wordTimed),
    lines: lineCount(record.syncedLyrics || record.plainLyrics || ''),
    preview: previewLines(record.syncedLyrics || record.plainLyrics || '', 2),
    score: Math.max(0, Math.min(99, Math.round(Number(record.score) || 0))),
    same: Boolean(record.same),
    script: record.script || detectScript(record.plainLyrics || ''),
    scriptLabel: SCRIPT_LABEL[record.script] || '',
    auto: chosen ? recordKey(chosen) === recordKey(record) : false,
    // Why it is here rather than on the stage: the panel can say it in a word.
    note: record.wordTimed ? 'word timing' : record.synced ? 'line timing' : 'no timing',
    wantedDuration: Number(wanted.duration) || 0,
  };
}

/* ── the picked record's word timing ──────────────────────────────────
 *
 * `LyricsOverride` is plain and synced text; word timing is a richer shape and only the
 * provider has it. It is kept in process, keyed by the same song key, for as long as the app
 * runs: a restart costs a re-lookup, never a wrong answer, and the words themselves are still
 * saved in the database either way.
 */
const PICKED_WORDS = new Map();
const PICKED_WORDS_LIMIT = 200;
function rememberWords(key, record) {
  if (!key) return;
  if (PICKED_WORDS.size >= PICKED_WORDS_LIMIT) PICKED_WORDS.delete(PICKED_WORDS.keys().next().value);
  PICKED_WORDS.set(key, { source: record.source, words: record.words, wordTimed: true });
}
function readWords(key) { return key ? PICKED_WORDS.get(key) || null : null; }

/* ── owner check (unchanged) ─────────────────────────────────────────────── */

const accessToken = (password = '') => crypto.createHash('sha256').update(`jash-theatre:${password}`).digest('hex');

/**
 * Only the owner may rewrite the saved lyrics: the panel runs inside their session, and the same
 * rule already guards the playlist API. A local install with no password configured is its own
 * owner, so it stays open — the picker would be useless behind a login nobody set up.
 */
function isAuthorized(request) {
  const configuredPassword = process.env.PASS || process.env.SPACE_PASSWORD || process.env.APP_PASSWORD || '';
  const adminToken = process.env.MUSIC_ADMIN_TOKEN || process.env.SYNC || '';
  if (!configuredPassword && !adminToken) return true;
  if (verifyRequestToken(request)) return true;
  const token = request.headers.get('x-jash-token') || request.headers.get('x-music-admin-token') || new URL(request.url).searchParams.get('token') || '';
  if (adminToken && token === adminToken) return true;
  if (configuredPassword && token === accessToken(configuredPassword)) return true;
  return false;
}

/* ── POST: pin a record, or clear the pin ─────────────────────────────────── */

/**
 * POST /api/music/lyrics — { action: 'choose' | 'clear', …song, candidateId }
 *
 * `candidateId` is `<source>:<record>` (what the panel's list shows). The record is fetched from
 * the provider again — never trusted from the browser — and saved through the same store the admin
 * panel uses, so the choice wins on every device, survives an outage and appears in the Lyrics tab.
 */
export async function POST(request) {
  if (!isAuthorized(request)) {
    return json({ ok: false, message: 'Sign in to change the saved lyrics.' }, 401);
  }
  try {
    const body = await request.json().catch(() => ({}));
    const song = {
      title: String(body.title || ''), artist: String(body.artist || ''), album: String(body.album || ''),
      duration: Number(body.duration) || 0, id: String(body.id || ''),
    };
    const key = lyricsSongKey(song);
    if (!key) return json({ ok: false, message: 'This song has no identity to save lyrics against.' }, 400);

    if (body.action === 'clear') {
      const before = await LyricsOverride.findOne({ key }).lean().catch(() => null);
      PICKED_WORDS.delete(key);
      const removed = await deleteLyricsOverride(key);
      if (removed) {
        await recordAction({
          area: 'lyrics', action: 'lyrics.clear', targetModel: 'LyricsOverride',
          summary: `Cleared the saved lyrics for “${before?.title || song.title}” — back to the automatic match`,
          target: { kind: 'lyrics-override', key, label: before?.title || song.title },
          before: before ? lyricsSnapshot(before) : null, after: null,
        });
      }
      return json({ ok: true, cleared: Boolean(removed) });
    }

    if (body.action !== 'choose') return json({ ok: false, message: 'Unknown lyrics action.' }, 400);

    const raw = String(body.candidateId || '');
    const separator = raw.indexOf(':');
    const source = separator > 0 ? raw.slice(0, separator) : 'lrclib';
    const recordId = separator > 0 ? raw.slice(separator + 1) : raw;
    if (!recordId) return json({ ok: false, message: 'No lyric record was chosen.' }, 400);

    // Fetch the record from its own provider — never trust a copy sent by the browser.
    const record = await fetchRecord(source, recordId, song);
    if (!record) return json({ ok: false, message: 'That record is no longer available at the provider.' }, 404);
    if (!record.plainLyrics?.trim() && !record.syncedLyrics?.trim()) {
      return json({ ok: false, message: 'That record has no lyrics text in it.' }, 409);
    }

    const before = await LyricsOverride.findOne({ key }).lean().catch(() => null);
    const note = `Chosen from ${source} record ${recordId} — ${normalize(record.title || '')}`
      + `${record.artist ? ` · ${normalize(record.artist)}` : ''}${record.script ? ` · ${record.script}` : ''}`;
    await saveLyricsOverride(song, { plainLyrics: record.plainLyrics, syncedLyrics: record.syncedLyrics, note: note.slice(0, 400), origin: 'user' });
    // The record's own word timing is kept beside the saved words — the override document holds
    // text only, so without this a word-timed record lost its per-word highlight the moment it
    // was chosen by hand, which is the one thing choosing it by hand is for.
    if (Array.isArray(record.words) && record.words.length) rememberWords(key, record);
    else PICKED_WORDS.delete(key);
    // The remembered lookup for this song described the record *before* the choice.
    bundles.delete(key);
    const after = await LyricsOverride.findOne({ key }).lean().catch(() => null);
    await recordAction({
      area: 'lyrics', action: 'lyrics.choose', targetModel: 'LyricsOverride',
      summary: `Picked a different lyrics record for “${song.title}” — ${record.syncedLyrics ? 'synced' : 'plain'} version, ${normalize(record.title || '')} (${source})`,
      target: { kind: 'lyrics-override', key, label: song.title },
      before: before ? lyricsSnapshot(before) : null,
      after: after ? lyricsSnapshot(after) : null,
    });
    return json({
      ok: true, key, synced: Boolean(record.syncedLyrics), plainLyrics: record.plainLyrics, syncedLyrics: record.syncedLyrics,
      title: normalize(record.title || ''), artist: normalize(record.artist || ''), source,
      script: record.script || '',
    });
  } catch (error) {
    return json({ ok: false, message: error.message || 'Could not save that choice.' }, error.status || 503);
  }
}

/** One record by id, through the same providers the lookup uses. */
async function fetchRecord(source, recordId, song = {}) {
  const wanted = { title: song.title, artist: song.artist, album: song.album, duration: Number(song.duration) || 0 };
  try {
    if (source === 'lrclib') {
      const response = await fetch(`https://lrclib.net/api/get/${encodeURIComponent(recordId.replace(/[^0-9]/g, ''))}`, {
        cache: 'no-store', headers: { 'User-Agent': 'JaSH-ViBeS/11.0', Accept: 'application/json' }, signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const row = await response.json();
      const text = row.syncedLyrics || row.plainLyrics || '';
      return {
        source, recordId: String(row.id), title: row.trackName || '', artist: row.artistName || '', album: row.albumName || '',
        duration: Number(row.duration) || 0, synced: Boolean(row.syncedLyrics), plainLyrics: row.plainLyrics || String(row.syncedLyrics || '').replace(/^\s*\[[^\]]+\]\s*/gm, '').trim(),
        syncedLyrics: row.syncedLyrics || '', script: detectScript(text), wordTimed: false,
      };
    }
    if (source === 'lrcred') {
      const response = await fetch(`https://lrc.red/s/${encodeURIComponent(recordId)}.ttml`, {
        cache: 'no-store', headers: { 'User-Agent': 'JaSH-ViBeS/11.0' }, signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const parsed = parseTtml(await response.text());
      if (!parsed.lines.length) return null;
      const lrc = parsed.lines.map((line) => {
        const mins = Math.floor(line.time / 60);
        const secs = (line.time - mins * 60).toFixed(2).padStart(5, '0');
        return `[${String(mins).padStart(2, '0')}:${secs}]${line.text}`;
      }).join('\n');
      return {
        source, isrc: recordId, title: song.title, artist: song.artist, album: song.album, duration: Number(song.duration) || 0,
        synced: true, wordTimed: parsed.words.length > 0,
        // The words read as read, exactly like every other provider: this said `'tamil'` on the
        // strength of the document's xml:lang, which is the mistake the engine exists to avoid —
        // lrc.red's transliterated Apple text is latin, and labelling it Tamil put Tanglish in
        // the Tamil tier for every record chosen by hand.
        script: detectScript(parsed.lines.map((line) => line.text).join('\n')),
        plainLyrics: parsed.lines.map((line) => line.text).join('\n'),
        syncedLyrics: lrc,
        // The word spans travel with the record. Without them a record fetched by id carried
        // `wordTimed: false`, so a record chosen by hand — the only way to reach lrc.red's
        // timing by hand — answered as line-timed and the highlight was silently dropped.
        words: parsed.words,
      };
    }
    // Every other source is reproduced by asking it for this song and taking the row whose key
    // matches — the same code path as the lookup, so a pinned record is the one that was listed.
    const looked = await lookupLyrics({ ...wanted, sources: [source] });
    const found = looked.records.find((record) => recordKey(record) === `${source}:${recordId}`);
    return found || null;
  } catch { return null; }
}

function lyricsSnapshot(doc = {}) {
  return {
    key: doc.key || '', title: doc.title || '', artist: doc.artist || '', album: doc.album || '',
    plainLyrics: String(doc.plainLyrics || '').slice(0, 40000),
    syncedLyrics: String(doc.syncedLyrics || '').slice(0, 40000),
    note: doc.note || '', origin: doc.origin === 'admin' ? 'admin' : 'user',
  };
}

/* ── GET ──────────────────────────────────────────────────────────────────── */

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const id = String(searchParams.get('id') || '').trim();
  const title = String(searchParams.get('title') || '').trim();
  const artist = String(searchParams.get('artist') || searchParams.get('artists') || '').trim();
  const album = String(searchParams.get('album') || '').trim();
  const duration = Number(searchParams.get('duration') || 0);
  const exclude = String(searchParams.get('exclude') || '').slice(0, 500);
  const force = searchParams.get('force') === '1';
  // `reload=1` is the picker's signal: re-read the saved lyrics and skip the cached provider answer.
  // `force=1` stays what the rejection path needs — bypass everything, saved lyrics included.
  const reload = searchParams.get('reload') === '1';
  const wantsCandidates = searchParams.get('candidates') === '1';
  const forced = String(searchParams.get('source') || '').trim().toLowerCase();
  const song = { title, artist, album, duration, id };
  // One key for every branch of this request: the override lookup, the picked record's word
  // timing, and the scope of a refusal.
  const songKey = lyricsSongKey(song);

  const metadata = lyricRequestMetadata({ title, artist, album, duration });
  const wanted = { title: metadata.title, artist: metadata.artist, album: metadata.album, duration: metadata.duration };

  /* the panel's one request: the record in use + every record found */
  if (wantsCandidates) {
    if (!title && !id) {
      return json({ ok: false, candidates: [], message: 'This song arrived without a title, so there is nothing to search for.', reason: 'missing-metadata' }, 400);
    }
    const fresh = reload || force;
    const [bundle, override] = await Promise.all([
      resolveBundle({ song, ...wanted, exclude, skipCache: fresh, skipMemory: force }),
      readLyricsOverride(song).catch(() => null),
    ]);
    // The note written by POST /choose carries the source and record id, so a pinned record is
    // shown as selected in the list rather than as a stranger among the options.
    const savedMatch = /Chosen from (\S+) record (\S+)/.exec(override?.note || '');
    const savedId = savedMatch ? `${savedMatch[1]}:${savedMatch[2]}` : '';
    const rows = (bundle.list || []).map((row) => ({ ...row, auto: row.id === bundle.autoId, saved: row.id === savedId }));
    const busy = bundle.reason === 'provider-error';
    return json({
      ok: true, wanted,
      autoId: bundle.autoId || '', savedId, current: override ? 'saved' : 'auto', savedAt: override?.updatedAt || null,
      busy, stale: busy, cached: Boolean(bundle.cached), retryable: busy, retryAfter: 2,
      candidates: rows, failures: bundle.failures || [], ms: bundle.ms || 0,
      // The languages found, in the order the list is ranked by — the panel prints this.
      languages: [...new Set(rows.map((row) => row.script).filter(Boolean))],
      message: busy ? 'A lyrics source could not be reached.' : (bundle.reason ? (MESSAGES[bundle.reason] || '') : ''),
    });
  }

  /* the owner's own lyrics win before anything is asked of a provider */
  const override = (!force && (title || id)) ? await readLyricsOverride(song) : null;

  /* No title, no lookup. `id` is the music catalogue's own track id, not a
   * lyrics provider's record id, so a request that carried only an id used to fall through to
   * `lookupLyrics({title: undefined})` and answer 200 with an unrelated record. The saved
   * override above is the one thing an id alone can be answered with. */
  if (!override && !title) {
    return json({ lyrics: '', plainLyrics: '', syncedLyrics: '', instrumental: false, source: 'none',
      reason: 'missing-metadata', message: MESSAGES['missing-metadata'], retryable: false });
  }

  /* `inst` and `user` were the admin panel's two special sources. Both are answered here so the
   * panel keeps working, and an unknown or unwired source id is refused instead of being
   * silently answered with the automatic record — the dead branch used to validate the id and
   * then fall through to exactly that. */
  if (forced && forced !== 'auto' && !WIRED_LYRICS_SOURCES.includes(forced)) {
    if (forced === 'inst') {
      return json({ lyrics: '', plainLyrics: '', syncedLyrics: '', instrumental: true, source: 'inst', applied: 'none' });
    }
    if (forced === 'user') {
      if (!override) return json({ lyrics: '', plainLyrics: '', syncedLyrics: '', source: 'user', applied: 'none', message: 'No saved lyrics for this song yet.' });
      return json({
        lyrics: override.plainLyrics || override.syncedLyrics, plainLyrics: override.plainLyrics || '',
        syncedLyrics: override.syncedLyrics || '', instrumental: false, source: 'user',
        applied: override.syncedLyrics ? 'synced' : 'plain', matched: null, matchVersion: LYRICS_MATCH_VERSION,
      });
    }
    return NextResponse.json(
      { lyrics: '', plainLyrics: '', syncedLyrics: '', source: forced, applied: 'none', reason: 'unwired-source',
        message: 'That source is not wired in this app.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  /* default: owner's lyrics, then the remembered answer, then every source */
  try {
    if (override) {
      const picked = readWords(songKey);
      return json({
        lyrics: override.plainLyrics || override.syncedLyrics, plainLyrics: override.plainLyrics || '',
        syncedLyrics: override.syncedLyrics || '', instrumental: false, source: 'user', sourceUrl: '',
        // Present only when the record that was chosen carried word timing in this process.
        words: picked?.words, wordTimed: Boolean(picked?.wordTiming || picked?.words?.length),
        pickedFrom: picked?.source || '',
        language: { script: detectScript(override.plainLyrics || override.syncedLyrics || ''), label: '', declared: '' },
        matched: { note: override.note || '', origin: override.origin, tier: 'user' },
        matchVersion: LYRICS_MATCH_VERSION, cached: false,
      });
    }
    const bundle = await resolveBundle({ song, ...wanted, exclude, skipCache: force || reload, skipMemory: force });
    if (bundle.result) {
      return json({
        ...bundle.result,
        cached: Boolean(bundle.cached),
        // The rest of the lookup travels with the stage's answer so the panel does not ask twice.
        others: (bundle.list || []).filter((row) => row.id !== bundle.autoId).slice(0, 12),
      });
    }
    if (bundle.reason === 'provider-error') {
      return NextResponse.json(
        { lyrics: '', plainLyrics: '', syncedLyrics: '', source: 'error', message: 'No lyrics source could be reached.', retryable: true, retryAfter: 2 },
        { status: 503, headers: { ...NO_STORE, 'Retry-After': '2' } },
      );
    }
    return json({
      lyrics: '', plainLyrics: '', syncedLyrics: '', source: 'none', reason: bundle.reason,
      message: MESSAGES[bundle.reason] || 'No lyrics for this song.', failures: bundle.failures || [],
      retryable: false, cached: Boolean(bundle.cached),
    });
  } catch (error) {
    // A source outage is a retryable outcome, never a "this song has no lyrics" verdict.
    return NextResponse.json(
      { lyrics: '', plainLyrics: '', syncedLyrics: '', source: 'error',
        message: error.message || 'Lyrics lookup failed', retryable: true, retryAfter: 2 },
      { status: 503, headers: { ...NO_STORE, 'Retry-After': '2' } },
    );
  }
}

const MESSAGES = {
  'missing-metadata': 'This song arrived without a title or artist, so there was nothing safe to look up.',
  'not-in-catalogue': 'None of the lyrics sources has this song. Nothing is substituted — you can paste the lyrics for it.',
  'language-mismatch': 'The only records found for this song were in another language or another edit, so none was shown.',
  'provider-error': 'No lyrics source could be reached.',
  'user-saved': '',
};
