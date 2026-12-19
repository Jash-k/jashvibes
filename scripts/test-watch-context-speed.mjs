import assert from 'node:assert/strict';
import { loadWatchContext } from '../lib/watch/contextLoader.js';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const signal = new AbortController().signal;

// Metadata, match and full episode details must all start before any completes.
{
  const meta = deferred(), match = deferred(), series = deferred(), urls = [];
  const request = (url) => {
    urls.push(url);
    if (url.startsWith('/api/tmdb/meta?')) return meta.promise;
    if (url.startsWith('/api/vault/match?')) return match.promise;
    if (url.startsWith('/api/tmdb/series/')) return series.promise;
    throw new Error(`unexpected ${url}`);
  };
  const promise = loadWatchContext('series', '123', 'title=Show&year=2024', request, signal);
  assert.equal(urls.length, 3, 'parallel requests start immediately');
  match.resolve({ hit: { id: 'one', matchedBy: 'tmdb' }, movie: { id: 'one', embeds: [{ season: 1, episode: 1, url: 'https://x.test' }] } });
  meta.resolve({ ok: true, tmdbId: 123, type: 'series', title: 'Show', year: '2024' });
  const result = await promise; // Must resolve even while series endpoint is pending.
  assert.equal(result.context.vault.id, 'one');
  assert.equal(urls.length, 3, 'matched movie included: no second Vault read');
  series.resolve({ seasons: [{ seasonNumber: 1, episodes: [{ episodeNumber: 2, name: 'Second' }] }] });
  assert.ok((await result.seriesEpisodes).some(e => e.episode === 2 && e.name === 'Second'));
}

// A corrected title must cause a new match, so parallelism never changes matching accuracy.
{
  let matches = 0;
  const request = async (url) => {
    if (url.startsWith('/api/tmdb/meta?')) return { ok: true, tmdbId: 44, type: 'movie', title: 'Correct', year: '2020' };
    if (url.startsWith('/api/vault/match?')) { matches++; return matches === 1 ? { hit: { id: 'wrong', matchedBy: 'title' }, movie: { id: 'wrong' } } : { hit: { id: 'right' }, movie: { id: 'right' } }; }
    throw new Error(`unexpected ${url}`);
  };
  const { context } = await loadWatchContext('movie', '44', 'title=Old&year=2020', request, signal);
  assert.equal(matches, 2); assert.equal(context.vault.id, 'right');
}

// Exact id match remains valid when only the display title was enriched.
{
  let matches = 0;
  const request = async (url) => {
    if (url.startsWith('/api/tmdb/meta?')) return { ok: true, tmdbId: 44, type: 'movie', title: 'Correct', year: '2020' };
    if (url.startsWith('/api/vault/match?')) { matches++; return { hit: { id: 'right', matchedBy: 'tmdb' }, movie: { id: 'right' } }; }
    throw new Error(`unexpected ${url}`);
  };
  const { context } = await loadWatchContext('movie', '44', 'title=Old&year=2020', request, signal);
  assert.equal(matches, 1); assert.equal(context.vault.id, 'right');
}

// Older match responses still load the matched record.
{
  const request = async (url) => {
    if (url.startsWith('/api/vault/match?')) return { hit: { id: 'legacy' } };
    if (url.startsWith('/api/vault?id=')) return { movie: { id: 'legacy' } };
    throw new Error(`unexpected ${url}`);
  };
  const { context } = await loadWatchContext('home', 'abc', 'title=Test', request, signal);
  assert.equal(context.vault.id, 'legacy');
}
// A Vault poster already has its record: no matching request and no wait for episodes.
{
  const series = deferred(), urls = [];
  const request = async (url) => {
    urls.push(url);
    if (url.startsWith('/api/vault?id=')) return { movie: { id: 'v1', title: 'Series', year: 2020, isSeries: true, tmdbId: 55, embeds: [] } };
    if (url.startsWith('/api/tmdb/meta?')) return { ok: true, tmdbId: 55, type: 'series', title: 'Series', year: '2020' };
    if (url.startsWith('/api/tmdb/series/')) return series.promise;
    throw new Error(`unexpected ${url}`);
  };
  const { context, seriesEpisodes } = await loadWatchContext('vault', 'v1', 'origin=vault&mediaType=series', request, signal);
  assert.equal(context.vault.id, 'v1');
  assert.ok(!urls.some(url => url.startsWith('/api/vault/match?')));
  series.resolve(null); await seriesEpisodes;
}

// A failed optional metadata lookup still permits the original matching result.
{
  const request = async (url) => {
    if (url.startsWith('/api/tmdb/meta?')) throw new Error('TMDB unavailable');
    if (url.startsWith('/api/vault/match?')) return { hit: { id: 'v' }, movie: { id: 'v' } };
    throw new Error(`unexpected ${url}`);
  };
  assert.equal((await loadWatchContext('movie', '12', 'title=Title', request, signal)).context.vault.id, 'v');
}

console.log('Watch context: overlapping requests, nonblocking episodes, exact and corrected matches, legacy fallback passed.');
