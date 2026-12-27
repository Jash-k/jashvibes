/** Direct MP4 matches directly against Moviesda; no external catalogue is read. */
import { slugify } from '@/lib/slug';
import { searchMoviesdaSeries } from '@/lib/moviesda/series';
import { searchMoviesdaMovie } from '@/lib/moviesda/resolve';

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

/** Search the upstream site itself, never a scraper repository. */
export async function matchMoviesda({ tmdbId, title = '', year = 0, allowSeries = false, fresh = false } = {}) {
  if (!title) return null;
  if (allowSeries) return matchSeriesLive({ title, year, tmdbId, fresh });
  const pageUrl = await searchMoviesdaMovie(title, Number(year) || 0, { fresh });
  if (!pageUrl) return null;
  return { id: `search:${slugify(String(title))}`, title: String(title), year: Number(year) || 0,
    tmdbId: Number(tmdbId) || 0, pageUrl, mp4Count: 0, embedCount: 0, kind: 'movie', source: 'search' };
}
