/**
 * Pins what the Vault summary is allowed to contain, and why it is the size it is.
 *
 * The Vault grid filters, sorts and searches ~8.5k titles in the browser, so the whole list
 * has to travel — but only the fields the grid reads. The summary used to strip `embeds` and
 * `pageUrl` and send every other field, which came to 4.8 MB. That cost more than bandwidth:
 *
 *   · the server re-serialized all of it and SHA-1'd it on every request, ~50 ms of blocked
 *     event loop, so a 513-byte `/api/providers` measured 531 ms while summaries were in
 *     flight — the Live section felt slow whenever the Vault was opening;
 *   · the browser wrote it to sessionStorage, an 87 ms synchronous stall on the main thread.
 *
 * The three things that must stay true after any future trim:
 *   1. every field the page, its filters and its sorts read is present;
 *   2. nothing that decides which tab a title lands in has changed — `pageUrl` was never in
 *      the summary, and putting it in would move up to 1,016 unresolvable-language titles
 *      between tabs;
 *   3. no playback URL (`embeds`) is in the summary.
 *
 * Run: node --import ./scripts/alias-register.mjs scripts/test-vault-summary.cjs
 */
'use strict';
const assert = require('node:assert');

(async () => {
  const { summarizeVault, hasVaultQuality } = await import('../lib/vaultSummary.js');
  const { vaultCategory } = await import('../lib/vaultBrowse.js');

  /* A catalogue shaped like the real one: a Tamil film, a dubbed film whose language is
   * unusable (the pageUrl fallback case), a series, and a record with nothing but an id. */
  const movies = [
    {
      id: 'agadha-2026', title: 'Agadha', year: 2026, poster: 'https://image.tmdb.org/t/p/w500/x.jpg',
      rating: 7.25, tmdbId: 123, imdbId: 'tt1234567', originalTitle: 'அகதா', originalYear: 2026,
      aliases: ['Agatha'], sourceOrder: { year: 2026, position: 3 }, addedAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z', category: 'tamil-movie', language: 'ta', originalLanguage: 'ta',
      quality: '720p', embedCount: 3, decade: '2020s', letter: 'A', kind: 'movie', origin: 'tamil',
      embeds: [{ url: 'https://host/1080p', quality: '1080p' }, { url: 'https://host/720p', quality: '720p' }, { url: 'https://host/720p-2', quality: '720p' }],
      pageUrl: 'https://moviesda36.com/agadha-2026-tamil-movie/',
    },
    {
      id: 'dubbed-unknown-lang', title: 'Dubbed Unknown', year: 2024, category: 'tamil-dubbed-movie',
      embedCount: 1, addedAt: '2026-10-01T00:00:00Z', rating: 0,
      embeds: [{ url: 'https://host/hd', quality: 'HD' }],
      pageUrl: 'https://isaidub.example/dubbed-unknown/',
    },
    {
      id: 'a-series', title: 'A Series', kind: 'series', isSeries: true, episodeCount: 12, year: 2025,
      category: 'tamil-series', originalLanguage: 'ta', embedCount: 12, addedAt: '2026-09-01T00:00:00Z', rating: 8,
      embeds: [{ url: 'https://host/ep1', quality: '720p' }],
    },
    { id: 'bare', title: 'Bare', embeds: [] },
  ];
  const summary = summarizeVault({ movies, facets: { total: 4 }, count: 4 });

  /* ── 1. nothing the page reads went missing ─────────────────────────────── */
  const REQUIRED = [
    'id', 'title', 'year', 'poster', 'rating',
    'aliases', 'originalTitle', 'originalYear',
    'category', 'kind', 'isSeries', 'episodeCount',
    'language', 'originalLanguage', 'quality', 'qualities', 'embedCount',
    'sourceOrder', 'addedAt', 'tmdbId', 'imdbId',
  ];
  for (const field of REQUIRED) {
    // Present on at least one record: `isSeries` and `episodeCount` only exist on series,
    // and `pick` drops absent fields rather than sending them as null.
    assert.ok(summary.movies.some((movie) => field in movie), `the summary must carry \`${field}\` somewhere — the grid reads it`);
  }
  assert.equal(summary.movies[0].title, 'Agadha');
  assert.deepEqual(summary.movies[0].qualities, ['1080p', '720p'], 'qualities are derived, de-duplicated, lowercased');
  assert.equal(summary.movies[0].embedCount, movies[0].embedCount, 'the source count survives even though the embeds do not');

  /* ── 2. no playback URL travels, and the dropped tail is really gone ─────── */
  for (const movie of summary.movies) {
    assert.ok(!('embeds' in movie), 'no playback URLs in the summary');
  }
  for (const gone of ['updatedAt', 'decade', 'letter', 'origin', 'tmdbType']) {
    assert.ok(!(gone in summary.movies[0]), `\`${gone}\` is not read by the grid and must not be sent`);
  }
  /* `pageUrl` is deliberately absent — see the header. */
  assert.ok(!('pageUrl' in summary.movies[0]), 'pageUrl stays out of the summary, as it always has');

  /* ── 3. which tab a title lands in is unchanged ─────────────────────────── */
  /*
   * This is the assertion that makes the trim safe. Classification must be identical whether
   * it is computed from the full record or from the summary — if it is not, trimming the
   * payload has silently moved a title from "Tamil Movies" to "Dubbed Movies".
   */
  for (let i = 0; i < movies.length; i += 1) {
    assert.equal(vaultCategory(summary.movies[i]), vaultCategory(movies[i]), `tab classification survives the trim for ${movies[i].id}`);
  }
  assert.equal(vaultCategory(summary.movies[0]), 'tamil-movie');
  assert.equal(vaultCategory(summary.movies[2]), 'tamil-series');

  /* ── 4. quality questions answer the same from either shape ─────────────── */
  for (const quality of ['1080p', '720p', 'HD', '360p']) {
    assert.equal(hasVaultQuality(summary.movies[0], quality), hasVaultQuality(movies[0], quality),
      `\`${quality}\` coverage matches the full record`);
  }
  // `hasVaultQuality` must still work on a record that only has embeds (the full-detail shape).
  assert.equal(hasVaultQuality(movies[2], '720p'), true, 'the embeds path still answers');

  /* ── 5. an empty record does not grow keys ─────────────────────────────── */
  const bare = summary.movies.find((movie) => movie.id === 'bare');
  assert.deepEqual(Object.keys(bare).sort(), ['id', 'title'], 'empty arrays and blank strings are not sent as keys');

  /* ── 6. it is actually much smaller ────────────────────────────────────── */
  const full = JSON.stringify({ movies });
  const lean = JSON.stringify(summary);
  assert.ok(lean.length < full.length, `the summary is smaller than the records it came from (${lean.length} vs ${full.length})`);

  console.log(`PASS vault summary: the grid's fields all survive, qualities are derived and de-duplicated, no playback URLs travel, tab classification and quality answers are identical to the full records (so a payload trim cannot move titles between tabs), empty fields cost no keys — ${full.length} → ${lean.length} bytes on this fixture.`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
