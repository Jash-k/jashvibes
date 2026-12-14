/**
 * moviesda background index — direct MP4 only.
 *
 * The watch page asks (in the background, never blocking playback) whether the
 * current title exists in the scraper's committed moviesda.json. Matching is by
 * tmdbId when present, else normalized title + year.
 *
 * embeds.json is no longer read — watch page has no iframe tier.
 * Only the STABLE pageUrl comes from here; playable links are minted on demand
 * by lib/moviesda/resolve.js.
 */
import { slugify } from '@/lib/slug';
import { searchMoviesdaSeries } from '@/lib/moviesda/series';
import { searchMoviesdaMovie } from '@/lib/moviesda/resolve';

const JSON_URL =
  process.env.MOVIESDA_JSON_URL ||
  'https://raw.githubusercontent.com/Jash-k/mv_scrapper/refs/heads/main/data/moviesda.json';
const INDEX_TTL_MS = Number(process.env.MOVIESDA_INDEX_TTL_MS || 30 * 60 * 1000);

const indexCache = { at: 0, entries: [] };

async function fetchJson(url) {
  const response = await fetch(url, {
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; JaSH-ViBeS/10.10)',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** Load + cache the moviesda index (best-effort: failures give an empty list). */
async function getMoviesdaIndex() {
  if (indexCache.at && Date.now() - indexCache.at < INDEX_TTL_MS) return indexCache.entries;
  try {
    const mp4List = await fetchJson(JSON_URL);
    const list = Array.isArray(mp4List) ? mp4List : [];
    const byId = new Map();
    for (const movie of list) {
      if (!movie?.pageUrl || !movie?.titleGuess) continue;
      const id = String(movie.id || `${slugify(movie.titleGuess)}-${movie.yearGuess || ''}`);
      const entry = byId.get(id) || {
        id,
        title: String(movie.titleGuess).trim(),
        year: Number(movie.yearGuess) || 0,
        tmdbId: Number(movie.tmdbId) || 0,
        pageUrl: String(movie.pageUrl),
        mp4Count: 0,
        embedCount: 0, // always 0 — embeds disabled
      };
      entry.mp4Count += (movie.qualities || []).filter(
        (q) => q && q.type !== 'iframe' && q.url && !/onestream/i.test(q.url),
      ).length;
      if (!entry.tmdbId && movie.tmdbId) entry.tmdbId = Number(movie.tmdbId) || 0;
      byId.set(id, entry);
    }
    indexCache.entries = [...byId.values()];
    indexCache.at = Date.now();
  } catch {
    // Keep previous cache if any; otherwise empty
    if (!indexCache.entries.length) indexCache.entries = [];
    indexCache.at = Date.now();
  }
  return indexCache.entries;
}

/**
 * Match a web series by title.
 *
 * The scraper index is movies-only, so a series has no entry to find: it is
 * located on the site itself (one or two URL guesses, then verified by the page
 * yielding episode links) and cached like any other match. Called only when the
 * index has nothing — a live search costs the source a fetch, so it is never the
 * first move.
 */
// Identity-scoped title alias: Netflix's verified alternate title for TMDB TV
// 328925. It is not a generic fuzzy match and cannot match a different series.
const SERIES_ALIASES = { 328925: ['Chaalchitra The Sacred Frame'] };
const seriesMatchCache = new Map(); // `slug|year` -> { at, match }
const SERIES_MATCH_TTL_MS = 6 * 60 * 60 * 1000;

async function matchSeriesLive({ title = '', year = 0, tmdbId = 0, fresh = false } = {}) {
  const slug = slugify(String(title || ''));
  if (!slug) return null;
  const key = `${Number(tmdbId) || 0}|${slug}|${year}`;
  const cached = seriesMatchCache.get(key);
  // A hit is always good. A *miss* is only good while it is fresh — and the viewer can
  // say it is not, by pressing Retry.
  if (cached && !(fresh && cached.match === null) && Date.now() - cached.at < SERIES_MATCH_TTL_MS) return cached.match;
  if (fresh) seriesMatchCache.delete(key);
  let found;
  try {
    found = await searchMoviesdaSeries(title, year);
    if (!found) for (const alias of SERIES_ALIASES[Number(tmdbId)] || []) {
      found = await searchMoviesdaSeries(alias, year);
      if (found) break;
    }
  } catch (error) {
    /* The search did not complete — the site did not answer. That is not evidence
     * that the series is missing, so nothing is cached and the error travels: the
     * source route turns it into "try again", which is true, instead of the
     * "no links, try another source" this used to become. Previously this was
     * swallowed to `null` AND cached as `null` for six hours, so one dropped
     * request meant the series stayed missing until the process restarted. */
    if (error?.unreachable) throw error;
    found = null;
  }
  if (!found) { seriesMatchCache.set(key, { at: Date.now(), match: null }); return null; }
  const match = {
    id: `series:${slug}`, title: String(title), year: Number(year) || 0, tmdbId: 0,
    pageUrl: found, mp4Count: 0, embedCount: 0, kind: 'series',
  };
  seriesMatchCache.set(key, { at: Date.now(), match });
  return match;
}

/**
 * Match a TMDB-known title against the index.
 * Exact tmdbId wins; otherwise normalized title (+ year when both sides know it).
 *
 * `allowSeries` opts a caller into the series path. Without it this stays exactly
 * what it was — the index lookup — so nothing that asked for a movie starts paying
 * for a live search.
 */
export async function matchMoviesda({ tmdbId, title, year, allowSeries = false, allowSearch = false, fresh = false } = {}) {
  // A movie index cannot establish a TV identity: movie and TV TMDB IDs are
  // separate namespaces. Never let a film match shadow a series lookup.
  if (allowSeries && title) return matchSeriesLive({ title, year, tmdbId, fresh });
  const entries = await getMoviesdaIndex();

  const wantedId = Number(tmdbId) || 0;
  if (wantedId) {
    const byId = entries.find((entry) => entry.tmdbId && entry.tmdbId === wantedId);
    if (byId) return byId;
  }

  const indexed = entries.length ? await matchIndexOnly({ title, year }) : null;
  if (indexed || !allowSearch || !title) return indexed;

  /* `allowSearch` was accepted by this function and then never acted on, so the
   * watch page's Direct MP4 provider could only ever find a film that happened to
   * be in the 22-entry scraper index. Everything newer — a film listed on the site
   * today — answered "no links" while the site had the links all along. The search
   * is the same one `/api/moviesda/match?search=1` has always used. */
  /* The series path needed care here because it remembers misses; this one does not.
   * `searchMoviesdaMovie` caches a URL only when it finds one, so a failed search
   * leaves nothing behind and the next attempt asks the site again — which is why a
   * movie that is merely slow has never been able to stick as "not available".
   * A thrown error is still passed through so a real failure is not mistaken for a
   * missing film. */
  let pageUrl;
  try {
    pageUrl = await searchMoviesdaMovie(title, Number(year) || 0);
  } catch (error) {
    if (error?.unreachable) throw error;
    pageUrl = null;
  }
  if (!pageUrl) return null;
  return { id: `search:${slugify(String(title))}`, title: String(title), year: Number(year) || 0, tmdbId: wantedId, pageUrl, mp4Count: 0, embedCount: 0, kind: 'movie', source: 'search' };
}

/** The index lookup on its own, so the series path can ask "is it a film first?". */
async function matchIndexOnly({ title = '', year = 0 } = {}) {
  const entries = await getMoviesdaIndex();
  if (!entries.length) return null;
  const wantedSlug = slugify(String(title || ''));
  if (!wantedSlug) return null;
  const wantedYear = Number(year) || 0;
  const byTitle = entries.filter((entry) => slugify(entry.title) === wantedSlug);
  if (!byTitle.length) return null;
  if (wantedYear && byTitle.some((entry) => entry.year)) {
    return byTitle.find((entry) => entry.year === wantedYear) || null;
  }
  return byTitle[0] || null;
}
