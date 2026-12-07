/*
 * The Direct MP4 source must cover web series, not just films.
 *
 * Films walk: item → quality folder → resolution → /download/<id> → server → MP4.
 * Series walk a different shape entirely: item (-tamil-web-series) → season page
 * (paginated) → /download/<episode>/ → download/file/<id> → download/page/<id> →
 * play page → inline base64 downloader → 302 → signed R2 MP4.
 *
 * Every one of these checks runs offline against captured markup: the parsers take
 * HTML rather than fetching it, and the URL classifiers are pure functions. What is
 * pinned is the set of decisions that made Direct MP4 answer "not available" for
 * every series, plus the ones that would make it play the *wrong episode*:
 *
 *   - a season is not an episode, and episode 5 of season 1 is not episode 5 of 3;
 *   - `epi-81-day-80` must read as episode 81, not 80;
 *   - a missing episode substitutes the nearest number and says so (`exact:false`);
 *   - a series page with no number on it is a refusal, never a guess;
 *   - `HD` (an unlabelled quality) must not sort above 1080p.
 *
 * Run: node --import ./scripts/alias-register.mjs scripts/test-moviesda-series.cjs
 */
const assert = require('node:assert/strict');

(async () => {
  const series = await import('../lib/moviesda/series.js');
  const { sortByQuality } = await import('../lib/moviesda/resolve.js');

  const {
    isSeriesUrl, isSeasonUrl, isEpisodeUrl, seasonOf, episodeOf,
    parseEpisodeLinks, parseSeasonPages, pickEpisode, parsePlayPage,
    qualityFromName, sizeLabel, parseSeriesListing,
  } = series;

  /* ── URL shape ─────────────────────────────────────────────────────────────── */
  assert.equal(isSeriesUrl('https://moviesda36.com/bigg-boss-2026-tamil-web-series/'), true);
  assert.equal(isSeriesUrl('https://moviesda36.com/bigg-boss-season-10-web-series/'), true);
  assert.equal(isSeriesUrl('https://moviesda36.com/once-more-2026-tamil-movie/'), false);
  assert.equal(isSeasonUrl('https://x/bigg-boss-season-10-web-series/'), true);
  // The classifier reads the shape, not the punctuation: the trailing slash matters
  // only when *building* a guess (the site redirects to movies.php without it, and
  // searchMoviesdaSeries always adds it).
  assert.equal(isSeriesUrl('https://x/bigg-boss-2026-tamil-web-series'), true);
  assert.equal(isSeasonUrl('https://x/bigg-boss-2026-tamil-web-series/'), false, 'an item is not a season');
  assert.equal(isEpisodeUrl('/download/bigg-boss-2026-season-10-epi-81-day-80-25-11-2026/'), true);
  assert.equal(isEpisodeUrl('/bigg-boss-season-10-web-series/'), false);

  /* ── season and episode numbers ────────────────────────────────────────────── */
  assert.equal(seasonOf('/bigg-boss-season-10-web-series/'), 10);
  assert.equal(seasonOf('/show-s3-web-series/'), 3);
  assert.equal(seasonOf('/no-season-here/'), 0);

  // Bigg Boss numbers by day as well as by episode: `epi-81-day-80` is episode 81.
  assert.equal(episodeOf('/download/bigg-boss-2026-season-10-epi-81-day-80-25-11-2026/'), 81);
  assert.equal(episodeOf('/download/show-season-2-episode-04/'), 4);
  assert.equal(episodeOf('/download/show-s02e07-x/'), 7);
  assert.equal(episodeOf('/download/show-season-1-ep-12/'), 12);
  assert.equal(episodeOf('/download/bigg-boss-season-10-web-series/'), 0, 'a season page states no episode');

  /* ── the episode list a season page carries ───────────────────────────────── */
  const seasonHtml = `
    <div class="f"><a href="/download/show-season-2-epi-12-day-11/">Ep 12</a></div>
    <div class="f"><a href="/download/show-season-2-epi-11-day-10/">Ep 11</a></div>
    <a href="/download/show-season-2-epi-11-day-10/">Ep 11 duplicate</a>
    <a href="/bigg-boss-season-2-web-series/">not an episode</a>
    <a href="/download/show-season-2-epi-10-day-9/">Ep 10</a>
    <a href="/bigg-boss-season-2-web-series/?page=3">3</a>`;
  const links = parseEpisodeLinks(seasonHtml, 'https://moviesda36.com/bigg-boss-season-2-web-series/');
  assert.equal(links.length, 3, 'three episodes, the duplicate removed, navigation dropped');
  assert.deepEqual(links.map((l) => l.episode), [12, 11, 10]);
  assert.equal(links[0].season, 2);
  assert.ok(links[0].url.startsWith('https://moviesda36.com/download/'), 'links are absolute');
  assert.equal(links[0].label, 'Ep 12');
  assert.deepEqual(parseSeasonPages(seasonHtml, 'https://moviesda36.com/x/'), ['https://moviesda36.com/bigg-boss-season-2-web-series/?page=3']);

  /* ── choosing the episode ─────────────────────────────────────────────────── */
  const exact = pickEpisode(links, { season: 2, episode: 11 });
  assert.equal(exact.episode, 11);
  assert.equal(exact.exact, true);
  assert.equal(exact.distance, 0);

  // The nearest number, and the answer says it is a substitution.
  const near = pickEpisode(links, { season: 2, episode: 13 });
  assert.equal(near.exact, false);
  assert.equal(near.episode, 12, 'closest episode below the wanted one');
  assert.equal(near.distance, 1);

  // A tie goes to the lower number: "the previous one" beats "the one after".
  const tied = pickEpisode([{ episode: 4 }, { episode: 6 }], { season: 1, episode: 5 });
  assert.equal(tied.episode, 4);

  // Seasons never mix. Episode 11 of season 7 is not episode 11 of season 2.
  assert.equal(pickEpisode(links, { season: 7, episode: 11 }), null, 'another season is not a candidate');
  // A link that states no season is still eligible (some pages omit it).
  assert.equal(pickEpisode([{ episode: 3, season: 0 }], { season: 4, episode: 3 }).episode, 3);

  // No number at all is a refusal, never a guess.
  assert.equal(pickEpisode(links, { season: 2, episode: 0 }), null);
  assert.equal(pickEpisode([], { season: 1, episode: 1 }), null);
  assert.equal(pickEpisode([{ episode: 0 }], { season: 1, episode: 5 }), null);

  /* ── the leaf: the signed downloader behind the play page ─────────────────── */
  const payload = Buffer.from('server=big2&hash=abc123&exp=1796549028&path=Moviesda.Mobi_-_Bigg_Boss_2026_Season_10_Epi_81_1080p.mp4&stream=0').toString('base64');
  const playHtml = `<html><body><script src="https://download.fastbytes.xyz/download.php?dl=${encodeURIComponent(payload)}"></script></body></html>`;
  const leaf = parsePlayPage(playHtml);
  assert.ok(leaf, 'the downloader is found');
  assert.ok(leaf.url.includes('download.php?dl='));
  assert.equal(leaf.file, 'Moviesda.Mobi - Bigg Boss 2026 Season 10 Epi 81 1080p.mp4', 'the filename is decoded and de-underscored');
  assert.equal(leaf.exp, 1796549028);
  assert.ok(leaf.expires.startsWith('2026-'), 'the token expiry is reported');
  assert.equal(parsePlayPage('<html>just ads</html>'), null, 'a page with no file is null, not a guess');

  /* ── quality, size ────────────────────────────────────────────────────────── */
  assert.equal(qualityFromName('Moviesda.Mobi_-_X_1080p_HD.mp4'), '1080p');
  assert.equal(qualityFromName('x-720p-y.mp4'), '720p');
  assert.equal(qualityFromName('Moviesda.Mobi_-_Bigg_Boss_Epi_81_.mp4'), '', 'an unstamped name states no resolution');
  assert.equal(qualityFromName('none.mp4', 'Season 10 720p Download 1080p'), '720p', 'the page advertises the fallback');
  assert.equal(qualityFromName('abc720p'), '', 'a number glued to a word is not a resolution');

  assert.equal(sizeLabel(1153224080), '1.1 GB');
  assert.equal(sizeLabel(943718400), '900 MB');
  assert.equal(sizeLabel(2048), '2 KB');
  assert.equal(sizeLabel(0), '', 'no size is empty, not 0 B');

  /* ── the series listing, matched on words rather than on a guessed slug ───── */
  const listing = `
    <a href="/bigg-boss-2026-tamil-web-series/">Bigg Boss (2026)</a>
    <a href="/bigg-boss-2025-tamil-web-series/">Bigg Boss (2025)</a>
    <a href="/bloodlines-2026-tamil-web-series/">Bloodlines (2026)</a>
    <a href="/tamil-movies/">A–Z</a>
    <a href="/bigg-boss-2026-tamil-web-series/">Bigg Boss (2026) again</a>`;
  const items = parseSeriesListing(listing, 'https://moviesda36.com/tamil-web-series-download/');
  assert.equal(items.length, 3, 'series items only, the repeat dropped, the A–Z link ignored');
  assert.equal(items[0].title, 'Bigg Boss (2026)');
  assert.equal(items[0].year, 2026);
  assert.ok(items[0].url.startsWith('https://moviesda36.com/bigg-boss-2026'), 'listing links are absolute');

  /* ── an unlabelled quality must not outrank a labelled one ────────────────── */
  const sorted = sortByQuality([{ quality: 'HD' }, { quality: '1080p' }, { quality: '720p' }, { quality: '360p' }]);
  assert.deepEqual(sorted.map((item) => item.quality), ['1080p', '720p', '360p', 'HD'],
    'HD is unlabelled, so it sorts after every tier — `indexOf` used to return -1 and put it first');
  // Health still outranks quality: a living 360p beats a dead 1080p.
  const healthy = sortByQuality([{ quality: '1080p', health: 'dead' }, { quality: '360p', health: 'ok' }]);
  assert.equal(healthy[0].quality, '360p');

  /* ── a search that could not run is not a search that found nothing ──────── */
  /*
   * The bug this pins: `searchMoviesdaSeries` caught every fetch failure and answered
   * `null`, and `matchSeriesLive` cached that `null` as "this series is not on the
   * site" for six hours. One dropped request — the source being slow, a mirror
   * refusing — meant the series stayed missing, and the watch page's Retry could not
   * clear it because the cache lives in the server process. Reachability and absence
   * have to be distinguishable for Retry to mean anything.
   */
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes('moviesda')) throw new Error('fetch failed');
      return realFetch(url);
    };
    await assert.rejects(
      () => series.searchMoviesdaSeries('Bloodlines', 2026),
      (error) => {
        assert.equal(error.unreachable, true, 'an unanswered search reports itself as unreachable');
        assert.match(error.message, /did not answer/);
        return true;
      },
    );

    // A 404 is a fact about the title and stays an ordinary `null`.
    globalThis.fetch = async (url) => {
      if (!String(url).includes('moviesda')) return realFetch(url);
      return { ok: false, status: 404, url: String(url), text: async () => '' };
    };
    assert.equal(await series.searchMoviesdaSeries('No Such Series At All', 2026), null,
      'a 404 from the site means "not there", which is a normal miss');
  } finally {
    globalThis.fetch = realFetch;
  }

  // With the network back, the same title resolves — the failure left nothing behind.
  assert.match(String(await series.searchMoviesdaSeries('Bloodlines', 2026)), /bloodlines/, 'a recovered network finds it again');

  /* ── the zero-padded season folder ──────────────────────────────────────── */
  /*
   * Court does not link `/the-court-season-1-.../`, it links `/the-court-season-01-.../`.
   * `isSeasonUrl` accepted `\d+` but `-season-01-` contains `-season-0` followed by `1`,
   * so the pattern failed on the trailing `1-` and the item page's own season link was not
   * recognised as a season at all.
   */
  assert.equal(series.isSeasonUrl('https://moviesda36.com/the-court-season-01-web-series/'), true,
    'a zero-padded season folder is a season folder');
  assert.equal(series.seasonOf('https://moviesda36.com/the-court-season-01-web-series/'), 1,
    'and its number reads as 1, not 01 or 0');
  assert.equal(series.isSeasonUrl('https://moviesda36.com/bigg-boss-season-10-web-series/'), true);

  /* ── the quality folder between the season and its episodes ──────────────── */
  /*
   * The shape that produced "The series page listed no episode links (layout may have
   * changed)" for Court: the season page holds no `/download/` links, only two folders.
   * The walker now descends into them; these assertions pin the parser that finds them.
   */
  const courtSeasonHtml = `<div class="f"> <img src="/assets/img/folder.svg" alt="[+]"> <a href="/the-court-2026-season-01-720p-hd-web-series/">The Court 2026 (Season 01) (720p HD)</a> </div>
<div class="f"> <img src="/assets/img/folder.svg" alt="[+]"> <a href="/the-court-2026-season-01-1080p-hd-web-series/">The Court 2026 (Season 01) (1080p HD)</a> </div>
<div class="inline-list-atoz"><li><a href="/tamil-movies/c/">C</a></li><li><a href="/download/some-other-thing-epi-1/">ep</a></li></div>`;
  const folders = series.parseQualityFolders(courtSeasonHtml, 'https://moviesda36.com/the-court-season-01-web-series/');
  assert.deepEqual(folders.map((f) => f.quality), ['1080p', '720p'],
    'the quality folders are found, best first, and the A–Z furniture and episode links are not');
  assert.match(folders[0].url, /the-court-2026-season-01-1080p-hd-web-series/);
  assert.equal(series.parseQualityFolders(courtSeasonHtml, 'https://x/').length, 2, 'and exactly the two there are');

  /* The season page of a series that *does* list episodes has no folders — the old shape
   * must not start walking into things it should not when episodes are already present. */
  const directHtml = '<li><a href="/download/bigg-boss-2026-season-10-epi-81-day-80-25-11-2026/">ep 81</a></li>';
  assert.equal(series.parseQualityFolders(directHtml, 'https://moviesda36.com/bigg-boss-season-10-web-series/').length, 0,
    'an episode list is not mistaken for quality folders');
  assert.equal(series.parseEpisodeLinks(directHtml, 'https://moviesda36.com/bigg-boss-season-10-web-series/').length, 1);

  console.log('PASS moviesda series: series/season/episode URL shapes, season+episode numbering (epi-81-day-80 → 81), the paginated episode list, exact-then-nearest with honest substitution, seasons never mixed, the base64 downloader and its filename/expiry, quality from the filename, sizes, and HD never outranking a real tier — an unanswered search is distinguished from absence (so a blip is never remembered as "not on the site"), a zero-padded season folder is recognised, and the quality folders a season page holds instead of episodes are found (Court\'s shape), all passed.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
