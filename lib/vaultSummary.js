/**
 * The Vault summary: everything the Vault grid needs, and nothing else.
 *
 * The grid filters, sorts and searches ~8.5k titles in the browser, so the whole list has
 * to travel. What it does not need is the tail of each record the detail surfaces use.
 * The summary used to strip only `embeds` and `pageUrl` and send the rest, which came to
 * 4.8 MB — and that mattered for more than bytes:
 *
 *   · Every request re-serialized all of it on the server main thread (~50 ms of blocking
 *     JSON.stringify), so while the Vault was loading, every other API on the page waited
 *     behind it. `/api/providers` — 513 bytes — took 531 ms when three summaries were in
 *     flight, which is what makes the Live section feel slow while the Vault is opening.
 *   · The browser writes it to sessionStorage: one 87 ms synchronous main-thread stall,
 *     because a string over 1 MB is often serialized by the engine on the calling thread.
 *
 * Fields dropped here are dropped only from the *summary*. `/api/vault` without
 * `view=summary` still returns the full record, and the watch page for a Vault title reads
 * it from there.
 *
 * `pageUrl` stays out on purpose. `vaultCategory` has a hostname fallback for records with
 * no usable language (1,016 of them: isaidub is dubbed, moviesda is not), but the summaries
 * this app has always served never carried `pageUrl` — the field was stripped here from the
 * start — so that fallback has never run for them and those titles are classified by
 * `category` instead. Adding it now would quietly move up to a thousand titles between the
 * Tamil and Dubbed tabs. Keeping the field out keeps the classification exactly as it was;
 * a change to how titles are bucketed should be made on purpose, not as a side effect of a
 * payload diet.
 */

/** The fields the grid, its filters, its sorts and `vaultCategory` actually read. */
const SUMMARY_FIELDS = [
  'id', 'title', 'year', 'poster', 'rating',
  'aliases', 'originalTitle', 'originalYear',
  'category', 'kind', 'isSeries', 'episodeCount',
  'language', 'originalLanguage',
  'quality', 'qualities', 'embedCount',
  'sourceOrder', 'addedAt',
  // Search matches these two as text, so they stay.
  'tmdbId', 'imdbId',
];

function pick(source, keys) {
  const out = {};
  for (const key of keys) {
    const value = source[key];
    if (value === undefined || value === null || value === '') continue;
    // An empty array or object still costs its brackets; nothing reads an empty list.
    if (Array.isArray(value) && !value.length) continue;
    out[key] = value;
  }
  return out;
}

export function summarizeVault(payload) {
  return {
    ...payload,
    view: 'summary',
    movies: payload.movies.map((movie) => {
      const qualities = [...new Set((movie.embeds || []).map((e) => String(e.quality || '').toLowerCase()).filter(Boolean))];
      const summary = pick(movie, SUMMARY_FIELDS);
      // `qualities` is derived from `embeds`, which the summary does not carry: it is the
      // only way the quality filters can see a title's resolutions, so it always travels.
      if (qualities.length) summary.qualities = qualities;
      return summary;
    }),
  };
}

export function hasVaultQuality(movie, quality) {
  const wanted = String(quality).toLowerCase();
  return Array.isArray(movie.qualities)
    ? movie.qualities.includes(wanted)
    : (movie.embeds || []).some(e => String(e.quality).toLowerCase() === wanted);
}
