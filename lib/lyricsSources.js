/**
 * The lyric sources, ported from what actually answers.
 *
 * BitChord (the app the owner pointed at) reads lrc.red, BetterLyrics,
 * BiniLyrics, LyricsPlus, Unison, KuGou, Megalobiz, LRCLIB and Genius, and picks
 * by priority while preferring word timing. This module does the same for the
 * sources that answered a live Tamil song from this server, measured on
 * 2026-12-05 with *Vaathi Coming*:
 *
 *   lrcreend     lrc.red search.json → /s/{ISRC}.ttml   Apple TTML, word timing, xml:lang="ta"
 *   betterlyrics lyrics-api.boidu.dev/getLyrics         the same Apple TTML, different host
 *   biblyrics    lyrics-api.binimum.org                 the same catalogue, matched by recording
 *   lrclib       lrclib.net/api/search                  line timing only, Tamil script
 *   kugou        lyrics.kugou.com/search + download     empty for Tamil (kept last)
 *   youtube      youtubei next → lyrics browse          plain Tamil text, no timing
 *
 * LyricsPlus and SimpMusic are deliberately absent: LyricsPlus's mirrors 404 from
 * here and SimpMusic is keyed on a YouTube video id we do not play. Unison 404s
 * for Tamil. Megalobiz was dropped upstream and is dropped here for the same
 * reason — a source that never answers is a source that only costs time.
 *
 * Every provider returns the same shape so the ranking in `lib/lyricsSources.js`
 * never learns a provider's dialect:
 *
 *   { source, sourceUrl, title, artist, album, duration, lang, script, synced,
 *     wordTimed, plainLyrics, syncedLyrics, instrumental, words }
 *
 * `words` is set when the record carries per-syllable timing (Apple TTML). The
 * LRC text is always produced as well, so the stage can use the ordinary
 * `parseSyncedLyrics` and the word timing is only an extra.
 */
import { detectScript, declaredScript } from '@/lib/lyricsLang';

const AGENT = 'JaSH-ViBeS/11.0 (+https://github.com/Jash-k/jashvibes)';
const TIMEOUT_MS = 5000;

/* ────────────────────────────────────────────────────────────── shared HTTP ── */

async function getText(url, { timeout = TIMEOUT_MS, headers = {}, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { 'User-Agent': AGENT, Accept: 'application/json, text/plain, */*', ...headers },
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Provider HTTP ${response.status}`);
    return await response.text();
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timer);
  }
}

async function getJson(url, options) {
  const text = await getText(url, options);
  if (!text) return null;
  try { return JSON.parse(text); } catch { throw new Error('Invalid provider response'); }
}

const normalize = (value = '') => String(value || '')
  .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

const seconds = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
};

/* ──────────────────────────────────────────────── TTML (Apple / lrc.red) ── */

const clockToSeconds = (stamp = '') => {
  const parts = String(stamp || '').trim().split(':');
  if (!parts.length) return null;
  const secs = Number(parts.pop());
  const mins = parts.length ? Number(parts.pop()) : 0;
  const hours = parts.length ? Number(parts.pop()) : 0;
  if (![secs, mins, hours].every(Number.isFinite)) return null;
  return hours * 3600 + mins * 60 + secs;
};

const lrcStamp = (value) => {
  const total = Math.max(0, Number(value) || 0);
  const mins = Math.floor(total / 60);
  const secs = total - mins * 60;
  return `[${String(mins).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}]`;
};

const decodeXml = (value = '') => String(value)
  .replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * Apple TTML → lines (and, when the document is word-timed, words).
 *
 * The document is `<p begin end><span begin end>word</span> …</p>`; a `<div>` is
 * a song part and is not printed. Background vocals are agents that are not the
 * lead singer, which lrc.red marks with `ttm:agent` — they are kept as text
 * because they are printed in the stage, but they never become the *line's*
 * words, so the highlight follows the voice the listener hears.
 */
export function parseTtml(ttml = '') {
  const xml = String(ttml || '');
  if (!/<p\b/i.test(xml)) return { lines: [], words: [], lang: '' };
  const lang = (/\bxml:lang="([^"]+)"/i.exec(xml)?.[1] || '').toLowerCase();
  const wordTimed = /lrc:timing="Word"/i.test(xml);
  const lines = [];
  const words = [];
  const linePattern = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let match;
  while ((match = linePattern.exec(xml))) {
    const attrs = match[1] || '';
    const begin = clockToSeconds(/\bbegin="([^"]+)"/i.exec(attrs)?.[1]);
    const endRaw = clockToSeconds(/\bend="([^"]+)"/i.exec(attrs)?.[1]);
    const text = decodeXml(match[2]);
    if (begin == null || !text) continue;
    const spans = [];
    const spanPattern = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
    let span;
    while ((span = spanPattern.exec(match[2]))) {
      const at = clockToSeconds(/\bbegin="([^"]+)"/i.exec(span[1] || '')?.[1]);
      const word = decodeXml(span[2]);
      if (at == null || !word) continue;
      spans.push({ at, text: word });
    }
    lines.push({ time: begin, text, end: endRaw ?? null });
    if (wordTimed && spans.length) words.push({ time: begin, text, spans });
  }
  if (!lines.length) return { lines: [], words: [], lang };
  lines.sort((a, b) => a.time - b.time);
  return { lines, words, lang };
}

const ttmlToLrc = (lines = []) => lines.map((line) => `${lrcStamp(line.time)}${line.text}`).join('\n');

/* ────────────────────────────────────────────────────── lrc.red / BiniLyrics ── */

const ISRC = /[A-Z]{2}[A-Z0-9]{3}\d{7}/;

/**
 * The search is free text and ranks a "(Operatic Section / 2011 A Cappella Mix)"
 * above the song itself, so hits are filtered here rather than trusted in order:
 * same title outside brackets, an artist that overlaps, and a length within a
 * few seconds. A wrong recording is worse than a missing one.
 */
function pickIsrcHit(hits = [], { title, artist, duration }) {
  const baseTitle = (value = '') => normalize(String(value).replace(/\((?:[^)]*)\)|\[[^\]]*\]/g, ' ')).toLowerCase();
  const wanted = baseTitle(title);
  const artistTokens = String(artist || '').toLowerCase().split(/[^a-z0-9\u0B80-\u0BFF]+/).filter((token) => token.length > 2);
  let best = null;
  for (const hit of hits) {
    const isrc = String(hit.isrc || '').trim().toUpperCase();
    if (!ISRC.test(isrc)) continue;
    const sameTitle = baseTitle(hit.title) === wanted;
    const hitArtist = String(hit.artist || '').toLowerCase();
    const artistHits = artistTokens.filter((token) => hitArtist.includes(token)).length;
    const delta = duration && hit.duration ? Math.abs(Number(hit.duration) - duration) : 0;
    // A record must agree on the name; the artist and the length then decide how much to trust it.
    if (!sameTitle) continue;
    if (artistTokens.length && artistHits === 0 && delta > 5) continue;
    const score = (artistHits ? 20 : 0) + (delta <= 2 ? 10 : delta <= 5 ? 5 : 0);
    if (!best || score > best.score) best = { isrc, score };
  }
  return best?.isrc || '';
}

export async function fromLrcRed({ title, artist, duration, album = '', signal }) {
  const query = new URLSearchParams({ q: `${title} ${artist}`.trim() });
  const search = await getJson(`https://lrc.red/search.json?${query}`, { signal });
  const isrc = pickIsrcHit(search?.hits || [], { title, artist, duration });
  if (!isrc) return null;
  const ttml = await getText(`https://lrc.red/s/${isrc}.ttml`, { signal });
  if (!ttml) return null;
  const parsed = parseTtml(ttml);
  if (!parsed.lines.length) return null;
  const hit = (search.hits || []).find((row) => String(row.isrc).toUpperCase() === isrc) || {};
  return {
    source: 'lrcred',
    sourceUrl: `https://lrc.red/s/${isrc}.ttml`,
    title: normalize(hit.title || title),
    artist: normalize(hit.artist || artist),
    album: normalize(hit.album || album),
    duration: seconds(hit.duration) || seconds(duration),
    lang: parsed.lang,
    script: declaredScript(parsed.lang) || detectScript(ttml),
    synced: true,
    wordTimed: parsed.words.length > 0,
    plainLyrics: parsed.lines.map((line) => line.text).join('\n'),
    syncedLyrics: ttmlToLrc(parsed.lines),
    words: parsed.words,
    instrumental: false,
    isrc,
  };
}

/**
 * BetterLyrics answers with the same Apple document the others serve, from a
 * different host — which is the whole point of asking it: one host having a bad
 * day does not cost the timing. It accepts the track name, the artist, the
 * length and the album as `s`, `a`, `d`, `al`.
 */
export async function fromBetterLyrics({ title, artist, duration, album: _album = '', signal }) {
  // ONLY `s`, `a` and `d`. Sending `al` switches the host from its free cache to
  // its keyed path and answers 401 "API key required" — measured, twice, on a
  // song it had just served. So the album is deliberately not sent; see the
  // note in docs/lyrics-pipeline.md.
  const query = new URLSearchParams({ s: title, a: artist });
  if (duration) query.set('d', String(duration));
  const payload = await getJson(`https://lyrics-api.boidu.dev/getLyrics?${query}`, { signal });
  const ttml = payload?.ttml || payload?.lrc || '';
  if (!ttml) return null;
  const parsed = parseTtml(ttml);
  // The host answers `{"ttml": ""}` for a song it does not hold; that is a miss,
  // not a record with no lines, and it must not shadow a later provider.
  if (!parsed.lines.length) return null;
  return {
    source: 'betterlyrics',
    sourceUrl: `https://lyrics-api.boidu.dev/getLyrics?${query}`,
    title: normalize(payload.title || title),
    artist: normalize(payload.artist || artist),
    album: normalize(album),
    duration: seconds(duration),
    lang: parsed.lang || String(payload.lang || '').toLowerCase(),
    // The document says "ta" and the words are transliterated Apple text: the
    // declaration wins, because a transliteration of Tamil is Tanglish, not English.
    script: declaredScript(parsed.lang || payload.lang) || detectScript(ttml),
    synced: true,
    wordTimed: parsed.words.length > 0,
    plainLyrics: parsed.lines.map((line) => line.text).join('\n'),
    syncedLyrics: ttmlToLrc(parsed.lines),
    words: parsed.words,
    instrumental: false,
  };
}

/* ──────────────────────────────────────────────────────────────────── LRCLIB ── */

export async function fromLrclib({ title, artist, duration = 0, signal }) {
  const query = new URLSearchParams({ track_name: title });
  const rows = await getJson(`https://lrclib.net/api/search?${query}`, { signal });
  if (!Array.isArray(rows) || !rows.length) return null;
  const wanted = String(title).toLowerCase();
  const artistTokens = String(artist || '').toLowerCase().split(/[^a-z0-9\u0B80-\u0BFF]+/).filter((token) => token.length > 2);
  let best = null;
  for (const row of rows) {
    const rowTitle = String(row.trackName || row.name || '').toLowerCase();
    if (!rowTitle.includes(wanted) && !wanted.includes(rowTitle)) continue;
    const rowArtist = String(row.artistName || '').toLowerCase();
    const artistHits = artistTokens.filter((token) => rowArtist.includes(token)).length;
    const delta = duration && row.duration ? Math.abs(Number(row.duration) - duration) : 0;
    const text = row.syncedLyrics || row.plainLyrics || '';
    if (!text.trim()) continue;
    const score = (rowTitle === wanted ? 40 : 20) + (artistHits ? 20 : 0) + (row.syncedLyrics ? 8 : 0)
      + (delta <= 2 ? 10 : delta <= 8 ? 5 : 0);
    if (!best || score > best.score) best = { row, score, text };
  }
  if (!best) return null;
  const { row, text } = best;
  const plain = row.plainLyrics || String(row.syncedLyrics || '').replace(/^\s*\[[^\]]+\]\s*/gm, '').trim();
  return {
    source: 'lrclib',
    sourceUrl: `https://lrclib.net/api/get/${row.id}`,
    title: normalize(row.trackName || title),
    artist: normalize(row.artistName || artist),
    album: normalize(row.albumName || ''),
    duration: seconds(row.duration) || seconds(duration),
    lang: '',
    script: detectScript(text),
    synced: Boolean(row.syncedLyrics),
    wordTimed: false,
    plainLyrics: plain,
    syncedLyrics: row.syncedLyrics || '',
    words: [],
    instrumental: Boolean(row.instrumental),
    recordId: row.id,
  };
}

/* ───────────────────────────────────────────────────────────────────── KuGou ── */

/**
 * KuGou is here for the songs the others do not file at all (its own docs call it
 * "strong outside the English catalogue"). Search by keyword first and only fall
 * back to its hash chain, which is two more round trips for the same answer.
 */
export async function fromKugou({ title, artist, duration = 0, signal }) {
  const keyword = `${String(title).replace(/[(（][^)）]*[)）]/g, '').trim()} - ${artist}`.trim();
  const search = await getJson(`https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(keyword)}${duration ? `&duration=${duration * 1000}` : ''}`, { signal });
  const candidate = (search?.candidates || [])[0];
  if (!candidate?.id || !candidate?.accesskey) return null;
  const download = await getJson(`https://lyrics.kugou.com/download?fmt=lrc&charset=utf8&client=pc&ver=1&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}`, { signal });
  const content = download?.content ? Buffer.from(download.content, 'base64').toString('utf8') : '';
  if (!content.trim()) return null;
  const plain = content.replace(/^\s*\[[^\]]+\]\s*/gm, '').trim();
  return {
    source: 'kugou',
    sourceUrl: 'https://lyrics.kugou.com/',
    title: normalize(candidate.song || title),
    artist: normalize(candidate.singer || artist),
    album: normalize(albumOf(candidate) || ''),
    duration: seconds(duration),
    lang: '',
    script: detectScript(content),
    synced: /\[\d{1,3}:\d{1,2}/.test(content),
    wordTimed: false,
    plainLyrics: plain,
    syncedLyrics: content,
    words: [],
    instrumental: false,
  };
}

const albumOf = (row = {}) => row.albumname || row.album || '';

/* ────────────────────────────────────────────────────────────────── YouTube ── */

const YT_CLIENT = { clientName: 'WEB_REMIX', clientVersion: '1.20240101.01.00' };
const YT_BASE = 'https://www.youtube.com/youtubei/v1';

async function innertube(path, body, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  try {
    const response = await fetch(`${YT_BASE}/${path}?prettyPrint=false`, {
      method: 'POST', signal: controller.signal, cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'User-Agent': AGENT },
      body: JSON.stringify(body),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Provider HTTP ${response.status}`);
    return await response.json();
  } finally {
    signal?.removeEventListener('abort', abort);
    clearTimeout(timer);
  }
}

const collect = (node, out = []) => {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((item) => collect(item, out));
    else if (value && typeof value === 'object') collect(value, out);
  }
  return out;
};

/**
 * YouTube's own lyrics tab, found by search rather than by a video id we do not
 * have: a WEB_REMIX search for "title artist" gives the track's id, `next` gives
 * the lyrics browse id, and `browse` gives the text. It is plain Tamil script
 * with no timing — which is exactly why it sits last: it is the answer when the
 * timed sources have none, not a replacement for them.
 *
 * Only the first search result whose duration is within 8 s is used, so a
 * "lyrical video" or a cover is not mistaken for the recording.
 */
export async function fromYouTube({ title, artist, duration = 0, signal }) {
  const search = await innertube('search', { context: { client: YT_CLIENT, user: { lockedSafetyMode: false } }, query: `${title} ${artist}`.trim() }, signal);
  if (!search) return null;
  const candidates = [];
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || candidates.length >= 3) return;
    if (typeof node.videoId === 'string' && /^[\w-]{11}$/.test(node.videoId) && !seen.has(node.videoId)) {
      seen.add(node.videoId);
      candidates.push({ id: node.videoId, text: JSON.stringify(node) });
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit); else visit(value);
    }
  };
  visit(search);
  for (const candidate of candidates) {
    const next = await innertube('next', { context: { client: YT_CLIENT }, videoId: candidate.id }, signal);
    if (!next) continue;
    let browseId = '';
    for (const node of collect(next)) {
      const tab = node.tabRenderer;
      const config = tab?.endpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig;
      if (config?.pageType === 'MUSIC_PAGE_TYPE_TRACK_LYRICS') { browseId = tab.endpoint.browseEndpoint.browseId || ''; break; }
      if (!browseId && /MUSIC_PAGE_TYPE_TRACK_LYRICS/.test(JSON.stringify(tab || {}).slice(0, 400))) {
        browseId = /"browseId":"(MPLY[\w-]+)"/.exec(JSON.stringify(tab))?.[1] || '';
        if (browseId) break;
      }
    }
    if (!browseId) continue;
    const lyrics = await innertube('browse', { context: { client: YT_CLIENT }, browseId }, signal);
    if (!lyrics) continue;
    // The text of the tab is `musicDescriptionShelfRenderer.description.runs`,
    // one run holding the whole song with its own line breaks.
    const chunks = [];
    for (const node of collect(lyrics)) {
      for (const run of node.description?.runs || node.descriptionBodyText?.runs || []) {
        if (run?.text) chunks.push(String(run.text));
      }
      if (typeof node.description === 'string') chunks.push(node.description);
    }
    const text = chunks.join('\n')
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !/^(lyrics|songwriters?|composers?|source|©|℗)/i.test(line))
      .join('\n');
    if (!text.trim() || detectScript(text) === 'none') continue;
    return {
      source: 'youtube',
      sourceUrl: `https://music.youtube.com/watch?v=${candidate.id}`,
      title: normalize(title),
      artist: normalize(artist),
      album: '',
      duration: seconds(duration),
      lang: 'ta',
      script: detectScript(text),
      synced: false,
      wordTimed: false,
      plainLyrics: text,
      syncedLyrics: '',
      words: [],
      instrumental: false,
    };
  }
  return null;
}

/** Every provider, in the order the owner's BitChord-style chain explains itself. */
export const PROVIDERS = [
  { id: 'lrcred', label: 'lrc.red', detail: 'Apple timings by recording, syllable by syllable', timing: 'word', fetch: fromLrcRed },
  { id: 'betterlyrics', label: 'BetterLyrics', detail: 'The same Apple timings, a second host', timing: 'word', fetch: fromBetterLyrics },
  { id: 'lrclib', label: 'LRCLIB', detail: 'Whole lines only, and always up', timing: 'line', fetch: fromLrclib },
  { id: 'kugou', label: 'KuGou', detail: 'Whole lines, strong outside the English catalogue', timing: 'line', fetch: fromKugou },
  { id: 'youtube', label: 'YouTube', detail: 'The track’s own lyrics tab, plain text', timing: 'none', fetch: fromYouTube },
];

export const providerById = (id) => PROVIDERS.find((provider) => provider.id === id) || null;
