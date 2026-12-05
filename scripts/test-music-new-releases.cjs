/**
 * test-music-new-releases.cjs — the contract of the Music section's "New" shelves.
 *
 * The failure this locks out: "New" was four search queries filtered by year, so the shelf
 * showed whatever the search engine ranked for the words "Tamil 2026" — mostly old albums and
 * two or three tracks. New is now JioSaavn's own New Releases feed (`content.getAlbums`, the
 * "see all" call of the home module `new_albums`), split into albums and tracks, newest first.
 *
 * Everything runs against a stubbed `fetch`: the mirror answers 404 (as the default one does),
 * and JioSaavn's API answers with fixtures. No network, no server.
 *
 * Run: node scripts/test-music-new-releases.cjs   (also part of `npm run verify`)
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const YEAR = new Date().getFullYear();
const artist = (id, name, role = '') => ({ id, name, role, type: 'artist' });

const FEED = {
  count: 4,
  last_page: true,
  data: [
    { id: 'a1', title: 'Album One', type: 'album', language: 'tamil', year: '', image: 'https://img/a1',
      more_info: { song_count: '4', release_date: `${YEAR}-11-20`, artistMap: { primary_artists: [], featured_artists: [], artists: [artist('1', 'Composer A', 'music')] } } },
    { id: 's1', title: 'Single One', type: 'song', language: 'tamil', year: String(YEAR), image: 'https://img/s1',
      more_info: { album_id: 'x1', album: 'Single One', duration: '200', release_date: `${YEAR}-12-01`,
        artistMap: { primary_artists: [artist('2', 'Singer B')], featured_artists: [], artists: [artist('2', 'Singer B'), artist('3', 'Actor C')] } } },
    { id: 'a2', title: 'Album Two', type: 'album', language: 'tamil', year: '',
      more_info: { release_date: `${YEAR}-12-02`, artistMap: { primary_artists: [artist('4', 'Composer D')], artists: [] } } },
    { id: 's9', title: 'Hindi Single', type: 'song', language: 'hindi',
      more_info: { release_date: `${YEAR}-12-03`, artistMap: { primary_artists: [artist('5', 'Singer E')] } } },
  ],
};

const ALBUM_ONE = {
  id: 'a1', title: 'Album One', more_info: { release_date: `${YEAR}-11-20`, song_count: '4' },
  list: [1, 2, 3, 4].map((n) => ({ id: `t${n}`, title: `Track ${n}`, type: 'song', image: `https://img/t${n}`,
    more_info: { duration: String(170 + n), album: 'Album One', album_id: 'a1', artistMap: { primary_artists: [artist('1', 'Composer A', 'music')] } } })),
};

const TRENDING = ['t', 'u', 'v', 'w', 'x', 'y'].map((id, index) => ({ id, title: `Trending ${index}`, type: 'song', language: 'tamil',
  more_info: { duration: '210', release_date: `${YEAR}-10-0${index + 1}`, artistMap: { primary_artists: [artist('7', 'Trending Singer')] } } }));

const SEARCH_SONGS = { results: [{ id: 'n1', title: 'Search Song', type: 'song', language: 'tamil',
  more_info: { duration: '190', release_date: `${YEAR}-05-01`, artistMap: { primary_artists: [artist('9', 'Search Singer')] } } }] };
const SEARCH_ALBUMS = { results: [{ id: 'na1', title: 'Search Album', type: 'album', language: 'tamil', year: String(YEAR),
  more_info: { artistMap: { artists: [artist('9', 'Search Singer')] } } }] };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-music-'));
  fs.copyFileSync('lib/musicApi.js', path.join(dir, 'musicApi.mjs'));
  fs.copyFileSync('lib/saavnDes.mjs', path.join(dir, 'saavnDes.mjs'));

  const calls = [];
  const savedFetch = globalThis.fetch;
  let feedFails = false;
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const call = url.searchParams.get('__call');
    if (!call) { calls.push(`mirror:${url.pathname}`); return new Response('not found', { status: 404 }); }
    calls.push(call);
    const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (call === 'content.getAlbums') {
      if (feedFails) throw new Error('feed unavailable');
      assert.equal(url.searchParams.get('n'), '30', 'the feed is asked for its own page size');
      return json(FEED);
    }
    if (call === 'content.getAlbumDetails') return json(url.searchParams.get('albumid') === 'a1' ? ALBUM_ONE : { list: [] });
    if (call === 'content.getTrending') return json(TRENDING);
    if (call === 'search.getResults') return json(SEARCH_SONGS);
    if (call === 'search.getAlbumResults') return json(SEARCH_ALBUMS);
    throw new Error(`unexpected call ${call}`);
  };

  try {
    const music = await import(pathToFileURL(path.join(dir, 'musicApi.mjs')).href);

    // ── the feed: albums and tracks, newest first ─────────────────────────────
    const feed = await music.getNewReleases('Tamil', 48);
    assert.equal(feed.source, 'jiosaavn', 'New comes from JioSaavn\'s own feed');
    assert.deepEqual(feed.albums.map((album) => album.id), ['a2', 'a1'], 'albums are newest first');
    assert.deepEqual(feed.albums.map((album) => album.releaseDate), [`${YEAR}-12-02`, `${YEAR}-11-20`]);
    assert.equal(feed.albums[1].artists, 'Composer A', 'an album with no primary artist still names its composer');
    assert.equal(feed.albums[0].artists, 'Composer D');
    assert.equal(feed.albums[1].year, String(YEAR), 'the year comes from the release date when the feed leaves it empty');

    assert.deepEqual(feed.tracks.map((track) => track.id), ['s1', 't1', 't2', 't3'],
      'singles and the newest albums\' first tracks, newest first; the fourth track of an album is not taken');
    assert.equal(feed.tracks[0].artists, 'Singer B', 'primary artists only — the cast is not the artist line');
    assert.equal(feed.tracks[0].releaseDate, `${YEAR}-12-01`);
    assert.equal(feed.tracks[1].releaseDate, `${YEAR}-11-20`, 'a track inherits its album\'s release date');
    assert.equal(feed.tracks[1].album, 'Album One');
    assert.equal(feed.tracks[0].durationLabel, '3:20');
    assert(!feed.tracks.some((track) => track.id === 's9'), 'another language never reaches a Tamil shelf');
    assert(!feed.albums.some((album) => album.id === 's1'), 'a single is not an album');

    // ── one feed per language, sliced per caller ──────────────────────────────
    const before = calls.length;
    const small = await music.getNewReleases('Tamil', 2);
    assert.deepEqual(small.tracks.map((track) => track.id), ['s1', 't1']);
    assert.deepEqual(small.albums.map((album) => album.id), ['a2', 'a1']);
    assert.equal(calls.length, before, 'a second caller is served from the cache, not from upstream');

    // ── trending: one list per language, whatever the limit ───────────────────
    const five = await music.getTrending('Tamil', 5);
    const three = await music.getTrending('Tamil', 3);
    assert.equal(five.length, 5);
    assert.deepEqual(three.map((track) => track.id), five.slice(0, 3).map((track) => track.id));
    assert.equal(calls.filter((call) => call === 'content.getTrending').length, 1, 'two limits, one upstream load');

    // ── the feed is down: the old search fallback still fills the shelf ───────
    feedFails = true;
    const mirrorsBefore = calls.filter((call) => call.startsWith('mirror:')).length;
    const fallback = await music.getNewReleases('Telugu', 10);
    assert.equal(fallback.source, 'search', 'a failed feed falls back, and says so');
    assert.deepEqual(fallback.tracks.map((track) => track.id), ['n1']);
    assert.deepEqual(fallback.albums.map((album) => album.id), ['na1']);
    const mirrorsAfter = calls.filter((call) => call.startsWith('mirror:')).length;
    assert.equal(mirrorsAfter, mirrorsBefore, 'a mirror that already failed is not asked again (it is parked)');
  } finally {
    globalThis.fetch = savedFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ── the shelves the Library draws ──────────────────────────────────────────
  const library = fs.readFileSync('components/music/CanvasLibrary.jsx', 'utf8');
  assert(library.includes('New albums') && library.includes('New tracks'), 'the New tab shows both shelves, each named');
  assert(library.includes('showDate={newShelf}'), 'both shelves show release dates');
  assert(library.includes('noteReady'), 'the tab reports when its content is on screen');
  const shell = fs.readFileSync('components/music/MusicShell.jsx', 'utf8');
  assert(shell.includes("useState('new')"), 'a fresh visit opens on New');
  const bits = fs.readFileSync('components/music/CanvasBits.jsx', 'utf8');
  assert(bits.includes('formatReleaseDate') && bits.includes('mc-track-date') && bits.includes('mc-card-date'), 'rows and cards carry the date');
  const core = fs.readFileSync('lib/musicCore.js', 'utf8');
  assert(core.includes('export function formatReleaseDate'), 'the date formatter is a pure helper');

  console.log('PASS music new releases: JioSaavn feed split into albums and tracks, newest first, singles plus the newest albums\' tracks, cached per language, search fallback, dated shelves.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
