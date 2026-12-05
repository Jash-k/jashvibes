import { saavnStreamUrls, desSelfTest } from './saavnDes.mjs';

const DEFAULT_SAAVN_API = 'https://saavnapi.onrender.com';

/*
 * B1 — stop calling a mirror that is not answering.
 *
 * The default mirror (saavnapi.onrender.com) answers 404 for every route. `fetchSaavn`
 * threw on it and every caller then fell back to JioSaavn's own API — correctly, but
 * only after paying a wasted round trip on *every single request*, including the
 * 25-second one a hanging mirror would cost. A base that fails is parked for a few
 * minutes, so `fetchSaavn` rejects immediately and callers go straight to native.
 */
const SAAVN_DEAD_TTL_MS = Number(process.env.SAAVN_DEAD_TTL_MS || 5 * 60 * 1000);
// A base that keeps failing is parked for longer each time (5 min, 10, 20, 40, 60): a mirror
// that has been 404ing for a day should cost one probe an hour, not one per five minutes.
const SAAVN_DEAD_MAX_MS = Number(process.env.SAAVN_DEAD_MAX_MS || 60 * 60 * 1000);
const deadBases = globalThis.__jashSaavnDeadBases || new Map();
globalThis.__jashSaavnDeadBases = deadBases;

function deadUntil(entry) {
  if (!entry) return 0;
  return typeof entry === 'number' ? entry : entry.until || 0;
}

function parkBase(base) {
  const strikes = (typeof deadBases.get(base) === 'object' ? deadBases.get(base).strikes : 0) + 1;
  deadBases.set(base, { until: Date.now() + Math.min(SAAVN_DEAD_TTL_MS * 2 ** (strikes - 1), SAAVN_DEAD_MAX_MS), strikes });
}

/*
 * B3 — a small in-process cache for provider reads.
 *
 * Nothing in this module cached anything: every keystroke, every page load and every
 * charts view went upstream to a mirror that is currently 404ing, and then to
 * JioSaavn. Search results and charts do not change meaningfully inside a minute, and
 * one small container should not pay that cost once per visitor.
 */
// Five minutes: the shelves below (new releases, trending, charts, search) change on the
// order of hours upstream, and one small container should not pay for them once per visitor.
const MUSIC_CACHE_TTL_MS = Number(process.env.MUSIC_CACHE_TTL_MS || 5 * 60_000);
const musicCache = globalThis.__jashMusicCache || new Map();
globalThis.__jashMusicCache = musicCache;

async function cachedMusic(key, producer, worthCaching = (value) => Boolean(value) && (!Array.isArray(value) || value.length)) {
  const hit = musicCache.get(key);
  if (hit && Date.now() - hit.at < MUSIC_CACHE_TTL_MS) return hit.value;
  const value = await producer();
  // Empty and failed results are deliberately NOT cached: a momentarily flaky
  // upstream must not turn into minutes of "no results found".
  if (worthCaching(value)) {
    if (musicCache.size > 400) musicCache.clear();
    musicCache.set(key, { at: Date.now(), value });
  }
  return value;
}

const TAMIL_DIRECTORS = [
  'A.R. Rahman',
  'Ilaiyaraaja',
  'Yuvan Shankar Raja',
  'Harris Jayaraj',
  'Anirudh Ravichander',
  'G. V. Prakash Kumar',
  'D. Imman',
  'Santhosh Narayanan',
  'Vidyasagar',
  'Deva',
  'Sean Roldan',
  'Sam C. S.',
  'Ghibran',
  'Thaman S',
];

const TAMIL_DIRECTOR_OVERRIDES = {
  deva: {
    id: '15925885',
    brokenIds: ['455219'],
    name: 'Deva',
    searchName: 'Thenisai Thendral Deva',
    albumQuery: 'Deva Tamil 90s',
    role: 'Music Director',
    dominantType: 'music director',
    dominantLanguage: 'tamil',
  },
};

const HOME_NATIVE_SECTIONS = [
  { id: 'new_trending', title: 'Trending Now', sourceKey: 'new_trending', limit: 18, types: ['album', 'playlist'] },
  { id: 'new_albums', title: 'New Releases', sourceKey: 'new_albums', limit: 18 },
  { id: 'top-genres-moods', title: 'Top Genres & Moods', sourceKey: 'promo:vx:data:76', limit: 18 },
  { id: 'best-of-90s', title: 'Best Of 90s', sourceKey: 'promo:vx:data:185', limit: 18 },
];

function getSaavnApiBases() {
  const configured = [process.env.SAAVN, process.env.SAAVN_API, process.env.SAAVN_MIRRORS]
    .filter(Boolean)
    .join(',');
  const bases = configured
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return Array.from(new Set(bases.length ? bases : [DEFAULT_SAAVN_API]));
}

function saavnTimeoutMs() {
  // B2 — was 25s. A mirror that hangs instead of 404ing used to hold a request open
  // for twenty-five seconds, and because callers ran two query variants in parallel
  // that was twenty-five seconds on the *critical path of a search*. JioSaavn's own
  // API answers in ~400ms, so anything past a few seconds is already lost.
  const value = Number(process.env.SAAVN_TIMEOUT_MS || 4500);
  return Number.isFinite(value) && value >= 1000 ? value : 4500;
}

function normalizeWhitespace(value = '') {
  const text = String(value || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  // JioSaavn's own payloads carry the four-letter string "None" (and "null") where a
  // missing field should be. Left alone it renders as an album's artist line.
  return /^(none|null|undefined|n\/?a)$/i.test(text) ? '' : text;
}

function normalizeLookup(value = '') {
  return normalizeWhitespace(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function getTamilDirectorOverride(value = '') {
  const raw = String(value || '').trim();
  const key = normalizeLookup(raw);
  if (!key) return null;
  if (key === 'deva' || key === 'thenisai thendral deva' || raw === TAMIL_DIRECTOR_OVERRIDES.deva.id || TAMIL_DIRECTOR_OVERRIDES.deva.brokenIds.includes(raw)) {
    return TAMIL_DIRECTOR_OVERRIDES.deva;
  }
  return null;
}

function firstArray(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.tracks)) return value.tracks;
  if (Array.isArray(value?.songs)) return value.songs;
  if (Array.isArray(value?.data)) return value.data;
  if (Array.isArray(value?.data?.results)) return value.data.results;
  if (Array.isArray(value?.data?.songs)) return value.data.songs;
  if (value && typeof value === 'object') return [value];
  return [];
}

function bestImage(images) {
  if (Array.isArray(images)) {
    return [...images].reverse().find((item) => item?.url)?.url || images.find((item) => item?.url)?.url || '';
  }
  if (typeof images === 'string') return images;
  return '';
}

function imageFrom(item = {}) {
  return (
    bestImage(item.image) ||
    item?.images?.urls?.large_artwork ||
    item?.images?.urls?.medium_artwork ||
    item?.images?.urls?.small_artwork ||
    item?.artwork ||
    item?.album_image ||
    item?.artist_image ||
    ''
  );
}

function normalizeArtistList(artists, fallback = '') {
  const output = [];
  const seen = new Set();
  const add = (item) => {
    if (!item) return;
    const name = normalizeWhitespace(typeof item === 'string' ? item : item.name || item.title || '');
    if (!name) return;
    const id = String(typeof item === 'object' ? item.id || item.artistId || '' : '').trim();
    const key = (id || name).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    output.push({
      id: id || name,
      name,
      image: typeof item === 'object' ? imageFrom(item) : '',
      role: typeof item === 'object' ? item.role || item.dominantType || item.type || 'Artist' : 'Artist',
      url: typeof item === 'object' ? item.url || '' : '',
    });
  };

  if (Array.isArray(artists)) artists.forEach(add);
  else if (typeof artists === 'string') fallback = artists;
  else if (artists && typeof artists === 'object') {
    // A mirror's artist map (`primary`/`all`/`featured`) and JioSaavn's own (`primary_artists`/
    // `featured_artists`/`artists`) are the same idea under different keys. JioSaavn's `artists`
    // is everyone credited, cast included, so it is only used when there is no primary list.
    const mirror = [...(artists.primary || []), ...(artists.all || []), ...(artists.featured || [])];
    const native = artists.primary_artists?.length
      ? [...artists.primary_artists, ...(artists.featured_artists || [])]
      : [...(artists.artists || []), ...(artists.featured_artists || [])];
    (mirror.length ? mirror : native).forEach(add);
  }

  if (!output.length && fallback) {
    String(fallback)
      .split(/,|&|;|\band\b/gi)
      .map(normalizeWhitespace)
      .filter(Boolean)
      .slice(0, 8)
      .forEach((name) => add({ id: name, name }));
  }
  return output;
}

function artistNamesFromList(list = []) {
  return list.map((item) => item?.name).filter(Boolean).join(', ');
}

function artistNamesFromSaavn(artists, fallback = '') {
  return artistNamesFromList(normalizeArtistList(artists, fallback));
}

function mapSaavnArtist(item = {}) {
  const name = normalizeWhitespace(item.name || item.title || item.artist || 'Artist');
  return {
    id: String(item.id || item.artistId || name),
    name,
    image: imageFrom(item),
    role: item.role || item.dominantType || item.type || 'Artist',
    dominantType: item.dominantType || item.role || item.type || 'Artist',
    dominantLanguage: item.dominantLanguage || item.language || '',
    url: item.url || '',
  };
}

function streamsFromSaavn(item = {}) {
  const list = item.downloadUrl || item.download_url || item.more_info?.download_url || [];
  if (typeof list === 'string') return { auto: list };
  if (!Array.isArray(list)) return {};
  const streams = {};
  for (const entry of list) {
    if (!entry?.url) continue;
    const key = String(entry.quality || '').replace(/\s+/g, '').toLowerCase() || `q${Object.keys(streams).length + 1}`;
    streams[key] = entry.url;
  }
  return streams;
}

function durationLabel(seconds) {
  const n = Number(seconds || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  const min = Math.floor(n / 60);
  const sec = String(Math.floor(n % 60)).padStart(2, '0');
  return `${min}:${sec}`;
}

function mapSaavnTrack(item = {}) {
  const streamUrls = streamsFromSaavn(item);
  const id = String(item.id || item.songId || item.track_id || '');
  const title = normalizeWhitespace(item.name || item.title || item.song || 'Untitled');
  const artistList = normalizeArtistList(item.artists, item.artist || item.subtitle || '');
  return {
    provider: 'saavn',
    id: id || title,
    seokey: id ? `saavn:${id}` : '',
    trackId: id,
    title,
    artists: normalizeWhitespace(artistNamesFromList(artistList) || item.artist || item.subtitle || ''),
    artistList,
    album: normalizeWhitespace(item.album?.name || item.album || item.album_title || item.more_info?.album || ''),
    albumSeokey: item.album?.id || item.album_id || item.more_info?.album_id || '',
    language: normalizeWhitespace(item.language || ''),
    duration: String(item.duration || item.more_info?.duration || ''),
    durationLabel: durationLabel(item.duration || item.more_info?.duration),
    genres: normalizeWhitespace(item.genre || item.genres || ''),
    label: normalizeWhitespace(item.label || item.more_info?.label || ''),
    releaseDate: item.releaseDate || item.release_date || item.more_info?.release_date || item.year || '',
    playCount: item.playCount || item.play_count || item.play_count || 0,
    favoriteCount: item.favorite_count || 0,
    songUrl: item.url || item.song_url || '',
    albumUrl: item.album?.url || item.album_url || '',
    image: imageFrom(item),
    streamUrls,
    hasStreams: Object.values(streamUrls).some(Boolean),
  };
}

function mapSaavnAlbum(item = {}) {
  const artistList = normalizeArtistList(item.artists, item.artist || '');
  return {
    id: String(item.id || item.album_id || item.seokey || item.name || Math.random()),
    seokey: item.id || item.seokey || item.album_seokey || '',
    title: normalizeWhitespace(item.name || item.title || item.album || 'Untitled Album'),
    artists: normalizeWhitespace(artistNamesFromList(artistList) || item.artist || ''),
    artistList,
    language: normalizeWhitespace(item.language || ''),
    image: imageFrom(item),
    releaseDate: item.releaseDate || item.year || '',
    year: item.year || '',
    albumUrl: item.url || item.album_url || '',
    songCount: item.songCount || item.song_count || item.songs?.length || 0,
    description: normalizeWhitespace(item.description || ''),
  };
}

function mapSaavnPlaylist(item = {}) {
  return {
    id: String(item.id || item.playlist_id || item.seokey || item.name || Math.random()),
    seokey: item.id || item.seokey || item.playlist_seokey || '',
    title: normalizeWhitespace(item.name || item.title || 'Playlist'),
    language: normalizeWhitespace(item.language || ''),
    image: imageFrom(item),
    subtitle: normalizeWhitespace(`${item.songCount ? `${item.songCount} songs` : ''}${item.language ? ` • ${item.language}` : ''}` || item.description || 'Playlist'),
    description: normalizeWhitespace(item.description || ''),
    songCount: item.songCount || item.song_count || item.songs?.length || 0,
    url: item.url || '',
  };
}

async function fetchSaavn(path, params = {}) {
  const now = Date.now();
  const bases = getSaavnApiBases().filter((base) => deadUntil(deadBases.get(base)) <= now);
  const errors = [];

  // Every configured base is parked — fail immediately so the caller falls through to
  // the native JioSaavn API instead of waiting on hosts we already know are dead.
  if (!bases.length) throw new Error('Saavn API unavailable (all mirrors parked)');

  for (const base of bases) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), saavnTimeoutMs());
    try {
      const url = new URL(path.replace(/^\/+/, ''), `${base}/`);
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
      });
      const response = await fetch(url, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; JaSH-ViBeS-Music/2.0)' },
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`${base} returned ${response.status}: ${text.slice(0, 160)}`);
      }
      const payload = await response.json();
      deadBases.delete(base);
      return payload;
    } catch (error) {
      // B1 — park this base so the next request does not repeat the wait.
      parkBase(base);
      errors.push(error.name === 'AbortError' ? `${base} timed out waking up` : error.message);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`Saavn API failed: ${errors.join(' | ')}`);
}

async function fetchJioSaavnNative(call, params = {}, language = 'tamil') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), saavnTimeoutMs());
  try {
    const url = new URL('https://www.jiosaavn.com/api.php');
    url.searchParams.set('__call', call);
    url.searchParams.set('api_version', '4');
    url.searchParams.set('_format', 'json');
    url.searchParams.set('_marker', '0');
    url.searchParams.set('ctx', 'web6dot0');
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    });

    const lang = String(language || 'tamil').toLowerCase();
    const response = await fetch(url, {
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json,text/plain,*/*',
        Referer: 'https://www.jiosaavn.com/',
        Cookie: `L=${lang}`,
        'User-Agent': 'Mozilla/5.0 (compatible; JaSH-ViBeS-Music/2.0)',
      },
    });
    if (!response.ok) throw new Error(`JioSaavn native returned ${response.status}`);
    const text = await response.text();
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function normalizeNativeHomeItem(item = {}) {
  const title = normalizeWhitespace(item.title || item.name || '');
  const subtitle = normalizeWhitespace(item.subtitle || item.header_desc || '');
  return {
    ...item,
    name: item.name || item.title,
    title,
    subtitle,
    url: item.url || item.perma_url,
    playCount: item.playCount || item.play_count || item.play_count || item.more_info?.play_count || 0,
    releaseDate: item.releaseDate || item.more_info?.release_date || item.year || '',
    album: item.album || (item.more_info?.album ? { id: item.more_info?.album_id, name: item.more_info.album, url: item.more_info?.album_url } : undefined),
    artists: item.artists || item.more_info?.artistMap || item.more_info?.singers || subtitle || '',
    songCount: item.songCount || item.song_count || item.more_info?.song_count || 0,
    image: item.image || item.image_url || item.artwork || '',
  };
}

function mapNativeHomeCard(item = {}) {
  const normalized = normalizeNativeHomeItem(item);
  const type = String(normalized.type || '').toLowerCase();
  if (type === 'album') return { ...mapSaavnAlbum(normalized), type: 'album', subtitle: normalized.subtitle || normalized.language || 'Album' };
  if (type === 'playlist') return { ...mapSaavnPlaylist(normalized), type: 'playlist', subtitle: normalized.subtitle || normalized.language || 'Playlist' };
  if (type === 'song') return { ...mapSaavnTrack(normalized), type: 'song' };
  if (type === 'channel') return { ...mapSaavnPlaylist(normalized), type: 'playlist', subtitle: normalized.subtitle || 'Mood' };
  return null;
}

async function getNativeMusicHomeSections(language = 'Tamil') {
  const lang = String(language || 'Tamil').toLowerCase();
  const payload = await fetchJioSaavnNative('webapi.getLaunchData', {}, lang);
  return HOME_NATIVE_SECTIONS.map((section) => {
    const moduleTitle = payload?.modules?.[section.sourceKey]?.title;
    let items = Array.isArray(payload?.[section.sourceKey]) ? payload[section.sourceKey] : [];
    if (section.types?.length) items = items.filter((item) => section.types.includes(String(item.type || '').toLowerCase()));
    const mapped = dedupeBy(
      items.map(mapNativeHomeCard).filter(Boolean),
      (item) => `${item.type}:${item.id || item.title}`,
    ).slice(0, section.limit);
    return {
      id: section.id,
      title: moduleTitle || section.title,
      type: 'mixed',
      items: mapped,
    };
  });
}

function sortTamilFirst(items = []) {
  return items.sort((a, b) => {
    const at = String(a.language || '').toLowerCase() === 'tamil' ? 1 : 0;
    const bt = String(b.language || '').toLowerCase() === 'tamil' ? 1 : 0;
    if (at !== bt) return bt - at;
    return Number(b.playCount || 0) - Number(a.playCount || 0);
  });
}

function dedupeTracks(items = []) {
  const seen = new Set();
  const output = [];
  for (const item of items) {
    const key = `${String(item.title).toLowerCase()}|${String(item.artists).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }
  return output;
}

function dedupeBy(items = [], keyFn = (item) => item.id || item.title) {
  const seen = new Set();
  const output = [];
  for (const item of items || []) {
    if (!item) continue;
    const key = String(keyFn(item) || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    output.push(item);
  }
  return output;
}

function searchQueryVariants(query = '') {
  const raw = normalizeWhitespace(query);
  const cleaned = normalizeWhitespace(raw.replace(/\b(albums?|artists?|playlists?|songs?|tracks?|music|movie|soundtrack|ost)\b/gi, ' '));
  return Array.from(new Set([raw, cleaned].filter(Boolean)));
}

/*
 * B4 — try the cleaned spelling only when the raw one finds nothing.
 *
 * Both variants were fired in parallel on every keystroke. For most queries they are
 * the same string and the Set collapses them, but "leo songs" produced two upstream
 * requests for what is nearly always the same result set. The second spelling is now
 * a fallback rather than a parallel branch: one request in the common case.
 */
async function searchMirrorFirst(path, query, limit, mapFn) {
  for (const variant of searchQueryVariants(query)) {
    try {
      const payload = await fetchSaavn(path, { query: variant, limit });
      const items = firstArray(payload).map(mapFn).filter(Boolean);
      if (items.length) return items;
    } catch { /* mirror down or no match — try the next spelling, then native */ }
  }
  return [];
}

/*
 * ── native search fallback ─────────────────────────────────────────────────────
 *
 * The public Saavn mirrors rot: the default one (saavnapi.onrender.com) now answers
 * 404 for every route, which silently emptied the Album, Artist, Playlist and Search
 * surfaces in production — `fetchSaavn` swallows its errors and the callers treat an
 * empty array as "no results". JioSaavn's own web API still answers for metadata, so
 * every metadata search below runs mirror-first and falls back to native.
 *
 * Stream URLs are deliberately NOT covered by this fallback: the native payload only
 * carries an encrypted media URL, so playback keeps needing a configured mirror and
 * still says so in plain words when there is none.
 */
async function nativeSearchItems(call, query, limit, language = 'tamil') {
  const payload = await fetchJioSaavnNative(call, { q: query, p: 1, n: limit }, language);
  const results = payload?.results ?? payload?.data?.results ?? payload?.data ?? payload;
  return firstArray(results);
}

function nativeAlbums(items) {
  return items.map(normalizeNativeHomeItem).map(mapSaavnAlbum).filter((album) => album.title);
}

function nativeArtists(items) {
  return items.map(normalizeNativeHomeItem).map(mapSaavnArtist).filter((artist) => artist.name);
}

function nativePlaylists(items) {
  return items.map(normalizeNativeHomeItem).map(mapSaavnPlaylist).filter((item) => item.title);
}

const nativeTracksSafe = (items) => nativeTracks(items).filter((track) => !track.releaseDate || Number(String(track.releaseDate).slice(0, 4)) >= new Date().getFullYear() - 1);
const nativeAlbumsSafe = (items) => nativeAlbums(items).filter((item) => !item.year || Number(item.year) >= new Date().getFullYear() - 1);

function nativeTracks(items) {
  return items.map(normalizeNativeHomeItem).map(mapSaavnTrack).filter((track) => track.title);
}

export async function searchSongs(query, limit = 12) {
  return cachedMusic(`songs|${query}|${limit}`, async () => {
    try {
      const payload = await fetchSaavn('/api/search/songs', { query, limit });
      const items = sortTamilFirst(firstArray(payload).map(mapSaavnTrack).filter((track) => track.title));
      if (items.length) return items.slice(0, limit);
    } catch { /* mirror down — fall through to native */ }
    const native = await nativeSearchItems('search.getResults', query, limit).catch(() => []);
    return sortTamilFirst(nativeTracks(native)).slice(0, limit);
  });
}

export async function searchAlbums(query, limit = 12) {
  return cachedMusic(`albums|${query}|${limit}`, async () => {
    const mirrored = dedupeBy(
      (await searchMirrorFirst('/api/search/albums', query, limit, mapSaavnAlbum)).filter((album) => album.title),
      (album) => album.id || `${album.title}|${album.artists}`,
    );
    if (mirrored.length) return mirrored.slice(0, limit);
    const native = await nativeSearchItems('search.getAlbumResults', query, limit).catch(() => []);
    return dedupeBy(nativeAlbums(native), (album) => album.id || `${album.title}|${album.artists}`).slice(0, limit);
  });
}

export async function searchArtists(query, limit = 12) {
  return cachedMusic(`artists|${query}|${limit}`, () => loadSearchArtists(query, limit));
}

async function loadSearchArtists(query, limit) {
  const override = getTamilDirectorOverride(query);
  let items = dedupeBy(
    (await searchMirrorFirst('/api/search/artists', query, limit, mapSaavnArtist)).filter((artist) => artist.name),
    (artist) => artist.id || artist.name,
  );
  if (!items.length) {
    const native = await nativeSearchItems('search.getArtistResults', query, limit).catch(() => []);
    items = dedupeBy(nativeArtists(native), (artist) => artist.id || artist.name);
  }

  if (override) {
    const imageSource = items.find((artist) => normalizeLookup(artist.name) === 'deva') || items.find((artist) => artist.image);
    const fixed = {
      id: override.id,
      name: override.name,
      image: imageSource?.image || '',
      role: override.role,
      dominantType: override.dominantType,
      dominantLanguage: override.dominantLanguage,
      url: imageSource?.url || '',
    };
    items = [fixed, ...items.filter((artist) => artist.id !== override.id && !override.brokenIds.includes(String(artist.id)) && normalizeLookup(artist.name) !== 'deva')];
  }

  return items.slice(0, limit);
}

export async function searchPlaylists(query, limit = 12) {
  return cachedMusic(`playlists|${query}|${limit}`, async () => {
    const mirrored = dedupeBy(
      (await searchMirrorFirst('/api/search/playlists', query, limit, mapSaavnPlaylist)).filter((playlist) => playlist.title),
      (playlist) => playlist.id || playlist.title,
    );
    if (mirrored.length) return mirrored.slice(0, limit);
    const native = await nativeSearchItems('search.getPlaylistResults', query, limit).catch(() => []);
    return dedupeBy(nativePlaylists(native), (playlist) => playlist.id || playlist.title).slice(0, limit);
  });
}

/*
 * B4 (fan-out) — the trending view fired ten detail requests in parallel on every
 * home load, each a full round trip to JioSaavn, to fill a grid that shows 24 items.
 * The first few buckets already supply more than the view needs.
 */
const TRENDING_BUCKETS = Number(process.env.MUSIC_TRENDING_BUCKETS || 4);

// One list per language, whatever the caller asked for: the home fallback (18) and the
// Tracks tab (48) used to be two upstream loads of the same thing.
const TRENDING_MAX = 48;

export async function getTrending(language = 'Tamil', limit = 24) {
  const items = await cachedMusic(`trending|${String(language || 'Tamil').toLowerCase()}`, () => loadTrending(language, TRENDING_MAX));
  return items.slice(0, limit);
}

async function loadTrending(language, limit) {
  const lang = String(language || 'Tamil').toLowerCase();
  const nativeItems = await fetchJioSaavnNative('content.getTrending', {}, lang).catch(() => []);
  const trending = Array.isArray(nativeItems) ? nativeItems : [];

  const directSongs = trending
    .filter((item) => String(item.type || '').toLowerCase() === 'song')
    .map((item) => mapSaavnTrack(normalizeNativeHomeItem(item)))
    .filter((track) => track.title)
    .filter((track) => String(track.language || '').toLowerCase() === lang);

  const extraSongBuckets = await Promise.all(
    trending
      .filter((item) => ['album', 'playlist'].includes(String(item.type || '').toLowerCase()))
      .slice(0, TRENDING_BUCKETS)
      .map(async (item) => {
        try {
          const type = String(item.type || '').toLowerCase();
          const details = type === 'album'
            ? await getAlbumDetails(item.id, item.title || item.name)
            : await getPlaylistDetails(item.id, item.title || item.name);
          return (details.songs || [])
            .filter((track) => String(track.language || '').toLowerCase() === lang)
            .slice(0, 3);
        } catch {
          return [];
        }
      }),
  );

  const items = dedupeTracks(sortTamilFirst([...directSongs, ...extraSongBuckets.flat()]));
  if (items.length) return items.slice(0, limit);

  // Fallback only if the native JioSaavn trending API is unavailable.
  const fallback = await searchSongs(`${language} trending`, limit);
  return fallback.filter((track) => String(track.language || '').toLowerCase() === lang).slice(0, limit);
}

/*
 * ── New Releases: JioSaavn's own feed ─────────────────────────────────────────
 *
 * "New" used to be four search queries ("Tamil 2026", "Tamil latest 2026", …) filtered by
 * year. That is not a release feed: it is whatever the search engine ranked for those words,
 * so the shelf was mostly older albums and a handful of tracks.
 *
 * JioSaavn's home module `new_albums` ("New Releases") is paged by `content.getAlbums`, and
 * that call is the feed itself: the newest albums and singles for the language in the `L`
 * cookie, each with its release date. Albums and songs come back mixed — exactly the two
 * shelves the Library's New tab shows. The newest few albums are also opened for their first
 * tracks, so "New tracks" is not only singles.
 *
 * The search version is kept as the fallback for when the feed itself is unavailable.
 */
const NEW_RELEASE_PAGE_SIZE = 30; // the feed's own page: asking for more still returns 30
const NEW_ALBUM_SONGS = Number(process.env.MUSIC_NEW_ALBUM_SONGS || 3); // newest albums opened for tracks
const NEW_ALBUM_SONG_COUNT = 3; // tracks taken from each

function releaseTime(value = '') {
  const text = String(value || '').trim();
  if (!text) return 0;
  const parsed = Date.parse(/^\d{4}$/.test(text) ? `${text}-01-01` : text);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Newest first; anything without a date keeps the feed's order, after the dated items. */
function newestFirst(a, b) {
  const at = releaseTime(a.releaseDate);
  const bt = releaseTime(b.releaseDate);
  if (at === bt) return 0;
  if (!at) return 1;
  if (!bt) return -1;
  return bt - at;
}

async function loadNativeNewReleases(language) {
  const lang = String(language || 'Tamil').toLowerCase();
  const payload = await fetchJioSaavnNative('content.getAlbums', { p: 1, n: NEW_RELEASE_PAGE_SIZE }, lang);
  const albums = [];
  const singles = [];
  for (const raw of firstArray(payload?.data ?? payload)) {
    const item = normalizeNativeHomeItem(raw);
    const type = String(item.type || '').toLowerCase();
    const itemLanguage = String(item.language || '').toLowerCase();
    if (itemLanguage && itemLanguage !== lang) continue;
    if (type === 'album') {
      const album = mapSaavnAlbum(item);
      if (!album.title) continue;
      album.year = album.year || String(album.releaseDate || '').slice(0, 4);
      albums.push(album);
    } else if (type === 'song') {
      const track = mapSaavnTrack(item);
      if (track.title && track.trackId) singles.push(track);
    }
  }

  const newest = [...albums].sort(newestFirst);
  const fromAlbums = await Promise.all(
    newest.slice(0, Math.max(0, NEW_ALBUM_SONGS)).map(async (album) => {
      try {
        const details = await getAlbumDetails(album.id, album.title);
        return (details.songs || []).slice(0, NEW_ALBUM_SONG_COUNT).map((track) => ({
          ...track,
          album: track.album || album.title,
          albumSeokey: track.albumSeokey || album.id,
          releaseDate: track.releaseDate || album.releaseDate,
        }));
      } catch {
        return [];
      }
    }),
  );

  return {
    albums: newest,
    tracks: dedupeTracks([...singles, ...fromAlbums.flat()]).sort(newestFirst),
  };
}

async function loadSearchNewReleases(limit) {
  const currentYear = new Date().getFullYear();
  const minYear = currentYear - 1;
  const songQueries = [`Tamil ${currentYear}`, `Tamil latest ${currentYear}`, `new tamil songs ${currentYear}`, 'Think Indie Tamil'];
  const albumQueries = [`Tamil ${currentYear}`, 'Tamil'];

  const [songPayloads, albumPayloads] = await Promise.all([
    Promise.all(songQueries.map((query) => fetchSaavn('/api/search/songs', { query, limit: Math.ceil(limit / 2) }).catch(() => null))),
    Promise.all(albumQueries.map((query) => fetchSaavn('/api/search/albums', { query, limit: 16 }).catch(() => null))),
  ]);

  const tracks = dedupeTracks(
    songPayloads
      .flatMap((payload) => firstArray(payload).map(mapSaavnTrack))
      .filter((track) => track.title)
      .filter((track) => String(track.language || '').toLowerCase() === 'tamil')
      .filter((track) => !track.releaseDate || Number(String(track.releaseDate).slice(0, 4)) >= minYear),
  ).slice(0, limit);

  const albums = albumPayloads
    .flatMap((payload) => firstArray(payload).map(mapSaavnAlbum))
    .filter((item) => item.title)
    .filter((item) => !item.language || String(item.language).toLowerCase() === 'tamil')
    .filter((item) => !item.year || Number(item.year) >= minYear)
    .slice(0, 16);

  // No mirror configured (or a dead one) leaves both halves empty: ask JioSaavn
  // directly for metadata so "New" is never a blank shelf.
  const [nativeTracks, nativeAlbums] = tracks.length && albums.length ? [[], []] : await Promise.all([
    tracks.length ? [] : nativeSearchItems('search.getResults', songQueries[0], Math.ceil(limit / 2)).then(nativeTracksSafe).catch(() => []),
    albums.length ? [] : nativeSearchItems('search.getAlbumResults', albumQueries[0], 16).then(nativeAlbumsSafe).catch(() => []),
  ]);

  return {
    tracks: dedupeTracks([...tracks, ...nativeTracks]).slice(0, limit),
    albums: dedupeBy([...albums, ...nativeAlbums], (item) => item.id || item.title).slice(0, 16),
  };
}

async function loadNewReleases(language) {
  try {
    const feed = await loadNativeNewReleases(language);
    if (feed.albums.length || feed.tracks.length) return { ...feed, source: 'jiosaavn', fetchedAt: new Date().toISOString() };
  } catch { /* the feed is unavailable — fall back to search below */ }
  const search = await loadSearchNewReleases(48);
  return { ...search, source: 'search', fetchedAt: new Date().toISOString() };
}

const hasReleases = (value) => Boolean(value) && (value.tracks.length > 0 || value.albums.length > 0);

/**
 * New albums and new tracks for a language, newest first.
 * One feed per language is cached; every caller slices it.
 */
export async function getNewReleases(language = 'Tamil', limit = 24) {
  const feed = await cachedMusic(`new|${String(language || 'Tamil').toLowerCase()}`, () => loadNewReleases(language), hasReleases);
  return {
    tracks: feed.tracks.slice(0, limit),
    albums: feed.albums.slice(0, limit),
    source: feed.source,
    fetchedAt: feed.fetchedAt,
  };
}

export async function getCharts(limit = 16) {
  const items = await cachedMusic('charts|Tamil', () => loadCharts(48));
  return items.slice(0, limit);
}

async function loadCharts(limit) {
  try {
    const payload = await fetchSaavn('/api/search/playlists', { query: 'Tamil', limit });
    const mirrored = firstArray(payload).map(mapSaavnPlaylist).filter((item) => item.title);
    if (mirrored.length) return mirrored.slice(0, limit);
  } catch { /* mirror down — fall through to native */ }
  const native = await nativeSearchItems('search.getPlaylistResults', 'Tamil', limit).catch(() => []);
  return nativePlaylists(native).slice(0, limit);
}

export function getFallbackTamilArtists() {
  return TAMIL_DIRECTORS.map((name) => {
    const override = getTamilDirectorOverride(name);
    if (override) {
      return {
        id: override.id,
        name: override.name,
        image: '',
        role: override.role,
        dominantType: override.dominantType,
        dominantLanguage: override.dominantLanguage,
        url: '',
      };
    }
    return {
      id: name,
      name,
      image: '',
      role: 'Music Director',
      dominantType: 'music director',
      dominantLanguage: 'tamil',
      url: '',
    };
  });
}

export async function getTamilArtists() {
  // The name-only fallback is not worth remembering: a mirror that was down for a moment
  // must not cost five minutes of artists without pictures.
  return cachedMusic('artists|Tamil', loadTamilArtists, (value) => Array.isArray(value) && value.some((artist) => artist.image));
}

async function loadTamilArtists() {
  const results = await Promise.all(
    TAMIL_DIRECTORS.map((name) => fetchSaavn('/api/search/artists', { query: name, limit: 1 }).catch(() => null)),
  );
  return results.map((payload, index) => {
    const targetName = TAMIL_DIRECTORS[index];
    const override = getTamilDirectorOverride(targetName);
    const item = firstArray(payload)[0] || { name: targetName, role: 'Music Director', dominantType: 'music director', dominantLanguage: 'tamil' };
    const artist = mapSaavnArtist(item);
    if (override) {
      return {
        ...artist,
        id: override.id,
        name: override.name,
        role: override.role,
        dominantType: override.dominantType,
        dominantLanguage: override.dominantLanguage,
      };
    }
    return {
      ...artist,
      id: String(artist.id || targetName),
      name: artist.name || targetName,
      role: artist.role || 'Music Director',
      dominantType: artist.dominantType || 'music director',
      dominantLanguage: artist.dominantLanguage || 'tamil',
    };
  });
}

function hasArtistRole(track, artistName, roleNeedle = 'music') {
  const wanted = normalizeLookup(artistName);
  return (track.artistList || []).some((artist) => normalizeLookup(artist.name) === wanted && String(artist.role || '').toLowerCase().includes(roleNeedle));
}

async function getDevaDetails() {
  const override = TAMIL_DIRECTOR_OVERRIDES.deva;
  const [searchArtistItems, songA, songB, albumItems] = await Promise.all([
    searchArtists('Deva', 4).catch(() => []),
    searchSongs(override.searchName, 50).catch(() => []),
    searchSongs('Deva Tamil 90s', 30).catch(() => []),
    searchAlbums(override.albumQuery, 30).catch(() => []),
  ]);

  const topSongs = dedupeTracks([...songA, ...songB])
    .filter((track) => hasArtistRole(track, 'Deva', 'music') || hasArtistRole(track, override.searchName, 'music'))
    .slice(0, 30);
  const topAlbums = albumItems
    .filter((album) => (album.artistList || []).some((artist) => normalizeLookup(artist.name) === 'deva'))
    .slice(0, 24);
  const image = searchArtistItems.find((artist) => normalizeLookup(artist.name) === 'deva')?.image || searchArtistItems.find((artist) => artist.image)?.image || topAlbums.find((album) => album.image)?.image || topSongs.find((track) => track.image)?.image || '';

  return {
    id: override.id,
    name: override.name,
    image,
    url: searchArtistItems.find((artist) => normalizeLookup(artist.name) === 'deva')?.url || '',
    followerCount: 0,
    fanCount: '',
    dominantLanguage: override.dominantLanguage,
    dominantType: override.dominantType,
    bio: [],
    topSongs,
    singles: [],
    topAlbums,
    similarArtists: [],
    fixedMatch: true,
  };
}

export async function getArtistDetails(id, fallbackName = '') {
  const override = getTamilDirectorOverride(id) || getTamilDirectorOverride(fallbackName);
  if (override?.name === 'Deva') return getDevaDetails();

  try {
    const payload = await fetchSaavn('/api/artists', { id });
    const data = payload?.data || payload;
    if (!data?.id) throw new Error('Artist not found');
    return {
      id: String(data.id),
      name: normalizeWhitespace(data.name || fallbackName || 'Artist'),
      image: imageFrom(data),
      url: data.url || '',
      followerCount: data.followerCount || 0,
      fanCount: data.fanCount || '',
      dominantLanguage: data.dominantLanguage || '',
      dominantType: data.dominantType || '',
      bio: Array.isArray(data.bio) ? data.bio : [],
      topSongs: sortTamilFirst(firstArray(data.topSongs).map(mapSaavnTrack).filter((track) => track.title)),
      singles: sortTamilFirst(firstArray(data.singles).map(mapSaavnTrack).filter((track) => track.title)),
      topAlbums: firstArray(data.topAlbums).map(mapSaavnAlbum).filter((album) => album.title),
      similarArtists: firstArray(data.similarArtists).map(mapSaavnArtist).filter((artist) => artist.name),
    };
  } catch (error) {
    const name = normalizeWhitespace(fallbackName || id || 'Artist');
    const [tracks, albums] = await Promise.all([
      searchSongs(`${name} Tamil`, 24).catch(() => []),
      searchAlbums(`${name} Tamil`, 16).catch(() => []),
    ]);
    return {
      id: String(id || name),
      name,
      image: tracks.find((track) => track.image)?.image || albums.find((album) => album.image)?.image || '',
      dominantLanguage: 'tamil',
      dominantType: 'Music Director',
      topSongs: tracks,
      singles: [],
      topAlbums: albums,
      similarArtists: [],
      fallback: true,
      warning: error.message,
    };
  }
}

export async function getAlbumDetails(id, fallbackTitle = '') {
  let firstError;
  try {
    const payload = await fetchSaavn('/api/albums', { id });
    const data = payload?.data || payload;
    if (!data?.id) throw new Error('Album not found');
    const songs = firstArray(data.songs).map(mapSaavnTrack).filter((t) => t.trackId);
    if (!songs.length && Number(data.songCount || data.song_count) > 0) throw new Error('Album track response is incomplete');
    return { ...mapSaavnAlbum(data), songs, warning: Number(data.songCount || 0) > songs.length ? 'The source returned a partial tracklist. Retry to refresh it.' : '' };
  } catch (e) { firstError = e; }
  try {
    const data = await fetchJioSaavnNative('content.getAlbumDetails', { albumid: id });
    const songs = firstArray(data.list || data.songs).map(normalizeNativeHomeItem).map(mapSaavnTrack).filter((t) => t.trackId);
    if (!songs.length) throw firstError;
    return { ...mapSaavnAlbum(normalizeNativeHomeItem(data)), id: String(id), title: data.title || data.name || fallbackTitle, songs, songCount: Number(data.more_info?.song_count) || songs.length, source: 'native' };
  } catch { throw firstError; }
}

export async function getPlaylistDetails(id, fallbackTitle = '') {
  const payload = await fetchSaavn('/api/playlists', { id });
  const data = payload?.data || payload;
  if (!data?.id) throw new Error('Playlist not found. Configure a working Saavn mirror.');
  const songs = firstArray(data.songs).map(mapSaavnTrack).filter((t) => t.trackId);
  return { ...mapSaavnPlaylist(data), songs, warning: !songs.length ? 'The provider returned no tracks for this playlist.' : '' };
}

/**
 * Everything the Music section opens with: the home shelves, the directors, the charts and
 * the New Releases feed. Cached as one value — every piece of it is an upstream call, and a
 * visitor who comes back to Music (or warms it from the rail) should not pay for them twice.
 */
export async function getMusicHome() {
  return cachedMusic('home|Tamil', loadMusicHome, (value) => Boolean(value) && (
    value.sections.some((section) => section.items?.length) || value.releases?.tracks?.length || value.releases?.albums?.length
  ));
}

async function loadMusicHome() {
  const warnings = [];
  const [sections, artists, playlists, releases] = await Promise.all([
    getNativeMusicHomeSections('Tamil').catch(async (error) => {
      warnings.push(`JioSaavn home: ${error.message}`);
      return [
        { id: 'trending-fallback', title: 'Trending Now', type: 'tracks', items: await getTrending('Tamil', 18).catch(() => []) },
        { id: 'new-releases-fallback', title: 'New Releases', type: 'tracks', items: await searchSongs('new tamil songs 2026', 18).catch(() => []) },
      ];
    }),
    getTamilArtists().catch((error) => { warnings.push(`Artists: ${error.message}`); return getFallbackTamilArtists(); }),
    getCharts(16).catch((error) => { warnings.push(`Playlists: ${error.message}`); return []; }),
    getNewReleases('Tamil', 24).catch((error) => { warnings.push(`New releases: ${error.message}`); return { tracks: [], albums: [] }; }),
  ]);

  return { sections, artists: artists?.length ? artists : getFallbackTamilArtists(), playlists, releases, warning: warnings[0] || '', warnings };
}

/*
 * ── song detail + streams: mirror first, JioSaavn native second ───────────────
 *
 * The mirror carries ready-made `downloadUrl` entries. When it is down — which it has
 * been for every route since saavnapi.onrender.com started answering 404 — the native
 * `song.getDetails` call still returns the song, but its media URL is DES-encrypted.
 * `lib/saavnDes.mjs` decrypts it (single DES expressed as 3DES, since Node 17 removed
 * `des-ecb`), and the quality suffixes are the same CDN object with `_96` swapped for
 * `_160` / `_320`.
 *
 * This is the difference between a player that looks right and one that plays: without
 * it, every track in production resolved to "no playable audio URL".
 */
export async function getSongInfo(seokey) {
  const raw = String(seokey || '').trim();
  if (!raw) throw new Error('Song id is required');
  if (/^(local|spotify|album|playlist|imported):/i.test(raw)) throw new Error('Only JioSaavn songs are supported');
  const id = raw.startsWith('saavn:') ? raw.replace(/^saavn:/, '') : raw;

  try {
    const payload = await fetchSaavn(`/api/songs/${encodeURIComponent(id)}`);
    const item = firstArray(payload)[0];
    if (item) {
      const track = mapSaavnTrack(item);
      if (track.hasStreams) return track;
    }
  } catch { /* mirror down — native below */ }

  return getNativeSongInfo(id);
}

/** `song.getDetails` for one id, with the encrypted media URL turned into streams. */
async function getNativeSongInfo(id) {
  const payload = await fetchJioSaavnNative('song.getDetails', { pids: id }).catch((error) => {
    throw new Error(`Song not found, and the native lookup failed: ${error.message}`);
  });
  const candidates = firstArray(payload?.songs || payload);
  const item = candidates.find((song) => song && (song.id === id || song.more_info?.encrypted_media_url || song.more_info?.media_url)) || candidates[0];
  if (!item) throw new Error('Song not found');
  const track = mapSaavnTrack(normalizeNativeHomeItem(item));
  const more = item.more_info || {};
  const encrypted = more.encrypted_media_url || more.encrypted_drm_media_url || '';
  if (encrypted) {
    track.streamUrls = saavnStreamUrls(encrypted, { is320: Boolean(more['320kbps']) }).urls;
  } else if (more.media_url) {
    track.streamUrls = { '320kbps': more.media_url };
  }
  track.id = String(item.id || track.id || id);
  track.seokey = `saavn:${track.id}`;
  track.trackId = track.id;
  track.duration = String(more.duration || track.duration || '');
  if (more.duration) track.durationLabel = durationLabel(more.duration);
  track.album = normalizeWhitespace(more.album || track.album || '');
  track.label = normalizeWhitespace(more.label || track.label || '');
  track.copyright = normalizeWhitespace(more.copyright_text || more.copyright || track.copyright || '');
  track.hasStreams = Object.values(track.streamUrls || {}).some(Boolean);
  if (!track.hasStreams) throw new Error('The music provider returned no playable audio URL.');
  return track;
}
