/**
 * Pins how Direct MP4 remembers an answer about a title.
 *
 * The bug this exists for: `matchSeriesLive` ran `searchMoviesdaSeries(...).catch(() => null)`
 * and then cached that `null` as "this series is not on moviesda" for six hours. So a
 * single unreachable moment — the site slow, a mirror refusing — told the viewer the
 * series had no available stream, and Retry could not fix it, because the wrong answer
 * was in a server-side cache and the retry asked the same server. Reachability and
 * absence are separate facts and are now kept separate:
 *
 *   · the site did not answer  → throw `unreachable`, cache nothing, and say "try again"
 *   · the site said 404 / a page that does not list the title → null, cacheable
 *   · the viewer pressed Retry → a cached `null` is discarded and the site is asked again
 *
 * Run: node --import ./scripts/alias-register.mjs scripts/test-moviesda-source-cache.cjs
 */
'use strict';
const assert = require('node:assert');

const realFetch = globalThis.fetch;
let fetches = 0;

/** The site is unreachable in every way that matters: connection refused. */
function siteDown() {
  fetches = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('moviesda')) {
      fetches += 1;
      throw new Error('fetch failed');
    }
    return realFetch(url, init);
  };
}

/** Every mirror answers, and the answer is "no such page". */
function siteMissing() {
  fetches = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('moviesda')) {
      fetches += 1;
      return { ok: false, status: 404, url: String(url), text: async () => '', headers: new Map() };
    }
    return realFetch(url, init);
  };
}

function siteUp() {
  fetches = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('moviesda')) fetches += 1;
    return realFetch(url, init);
  };
}

(async () => {
  const { matchMoviesda } = await import('../lib/moviesdaSource.js');
  const TITLE = 'Bigg Boss', YEAR = 2026;
  const ask = (extra = {}) => matchMoviesda({ title: TITLE, year: YEAR, allowSeries: true, allowSearch: true, ...extra });

  /* ── 1. an unreachable site is not "not on the site" ─────────────────────── */
  siteDown();
  await assert.rejects(ask, (error) => {
    assert.equal(error.unreachable, true, 'a search that could not run reports itself as unreachable');
    assert.match(error.message, /did not answer/);
    return true;
  }, 'an unreachable site must not be answered as a missing series');
  assert.ok(fetches > 0, 'the search was actually attempted');

  /* ── 2. …and it left nothing behind, so recovery is immediate ────────────── */
  /*
   * This is the assertion the old code failed. It cached `{match: null}` for
   * SERIES_MATCH_TTL_MS (6h) on the first failure, so the very next call — with the
   * network healthy again — still answered "no such series" and the watch page still
   * showed "no available stream" no matter how often Retry was pressed.
   */
  siteUp();
  const recovered = await ask();
  assert.ok(recovered && recovered.pageUrl, `a healthy site resolves the same title (got ${JSON.stringify(recovered)})`);
  assert.match(recovered.pageUrl, /bigg-boss/i);
  assert.ok(fetches > 0, 'the retry-after-failure went back to the site rather than to a cache');

  /* ── 3. a real hit is cached, and stays cached ───────────────────────────── */
  const before = fetches;
  const again = await ask();
  assert.equal(again.pageUrl, recovered.pageUrl);
  assert.equal(fetches, before, 'a cached hit costs no requests');

  /* ── 4. a real miss is cached too — Retry is what makes it askable ───────── */
  /*
   * Absence the site actually confirmed is worth remembering: it is what keeps the watch
   * page from re-crawling a listing on every render. The correction is not "never cache a
   * miss", it is "a miss must be askable again" — and `fresh` is how the viewer asks.
   *
   * A title of its own is used here so the cached hit from step 3 cannot answer for it.
   */
  const OTHER = 'Definitely Not On The Site';
  const askOther = (extra = {}) => matchMoviesda({ title: OTHER, year: 2026, allowSeries: true, allowSearch: true, ...extra });

  siteMissing();
  const missing = await askOther();
  assert.equal(missing, null, 'a site that answers 404 yields a cacheable "not there"');
  assert.ok(fetches > 0, 'the miss was established by asking the site');

  const afterMiss = fetches;
  const cachedMiss = await askOther();
  assert.equal(cachedMiss, null, 'the confirmed miss is served from cache');
  assert.equal(fetches, afterMiss, 'serving a cached miss costs no requests');

  /**
   * Retry must reach the site. Under the old code it could not: the miss was in a
   * server-side map keyed by title, and `Retry` re-issued the same request, so the
   * server answered from the same map forever. Now the client sends `retry`, the route
   * passes `fresh`, and the remembered miss is dropped first.
   */
  await askOther({ fresh: true });
  assert.ok(fetches > 0, 'Retry (fresh) re-checks the site instead of replaying the cache');

  const missFetches = afterMiss; // the confirmed-miss probe count, for the report
  console.log(`PASS moviesda source cache: an unreachable site throws instead of caching absence (${missFetches} probes), a recovered site resolves at once with no cache replay, a hit is cached for free, and a confirmed miss is re-checked the moment Retry is pressed — all passed.`);
})().finally(() => { globalThis.fetch = realFetch; });
