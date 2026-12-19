#!/usr/bin/env node
/**
 * test-live-pipeline.mjs — the Live TV contracts, without a database or network.
 *
 *   node --import ./scripts/alias-register.mjs scripts/live/test-live-pipeline.mjs
 *
 * It pins the whole chain a channel travels: feed text → normalised rows →
 * category / Tamil flags → grouped catalogue → playback policy → the
 * single-source rules. Everything here is pure, so a regression shows up in a
 * second.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseFeed, parseM3u, parseJsonFeed, detectFormat, stripStreamToken, normalizeCookie } from '@/lib/live/parse';
import { LIVE_CATEGORIES, classifyCategory, isTamilChannel, normalizeChannelName, featuredRank } from '@/lib/live/categories';
import { buildCatalogue, countCategories, groupMatches, variantQualityRank } from '@/lib/live/catalogue';
import { channelIdFor, deriveChannelFields, prepareEntries, REMOVED_SOURCE_IDS } from '@/lib/live/sync';
import { SEED_SOURCES, DEFAULT_SOURCE_ID, sourceIdFromLabel } from '@/lib/live/seedSources';
import { pickSource, clientSources } from '@/lib/live/sources';
import { buildAlternatives } from '@/lib/live/alternatives';
import { pickLandingGroup } from '@/lib/live/landing';
import { createLiveTvPolicy, buildClearKeys, buildLiveDrm } from '@/lib/player/policy/liveTv';
import { appendJioCookieToUrl, isJioChannel, isJioCookieValid, isScopedJioCookie, normalizeJioCookie } from '@/lib/jioPlayback';
import { needsRelay, buildRelayUrl } from '@/lib/live/resolve';
import { jioRenditionKey, isJioCdnUrl } from '@/lib/live/jioToken';

let passed = 0;
function report(label, error) {
  if (error) {
    console.error('  FAIL', label, '\n        ', error.message);
    process.exitCode = 1;
    return;
  }
  passed += 1;
  console.log('  PASS', label);
}

function check(label, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.then(() => report(label), (error) => report(label, error));
    }
    report(label);
  } catch (error) {
    report(label, error);
  }
  return Promise.resolve();
}

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));

const future = Math.floor(Date.now() / 1000) + 3600;
const past = Math.floor(Date.now() / 1000) - 3600;
const HMAC = 'a'.repeat(64);
const freshToken = (acl = '/*') => `__hdnea__=st=1700000000~exp=${future}~acl=${acl}~hmac=${HMAC}`;
const staleToken = `__hdnea__=st=1600000000~exp=${past}~acl=/*~hmac=${HMAC}`;
const KID = '25dd000e5523540cbd82ae7957fef7d7';
const KEY = 'f1d145d84b648242ef0b3ad2cac7eeb8';

/* ------------------------------------------------------------------ parse */
console.log('parse');

await check('M3U: name, logo, group, Tamil name, region, keys, cookie, user-agent', () => {
  const rows = parseFeed(`#EXTM3U
#EXTINF:-1 tvg-id="368" tvg-name="Star Vijay HD" tvg-logo="https://img/logo.png" group-title="Tamil", Star Vijay HD
#KODIPROP:inputstream.adaptive.license_type=clearkey
#KODIPROP:inputstream.adaptive.license_key=${KID}:${KEY}
#EXTVLCOPT:http-user-agent=PlayTV/7.1.5
#EXTHTTP:{"cookie":"${freshToken()}"}
https://jiotvmblive.cdn.jio.com/bpk-tv/Star_Vijay_HD_MOB/WDVLive/index.mpd
#EXTINF:-1 tvg-name-ta="சனா டிவி" tvg-region="Panruti;Cuddalore" group-title="PLC",Sana TV
https://stream.ottlive.co.in/sanatv/index.m3u8?origin=github.com
`);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'Star Vijay HD');
  assert.equal(rows[0].logo, 'https://img/logo.png');
  assert.equal(rows[0].group, 'Tamil');
  assert.deepEqual(rows[0].keys, [`${KID}:${KEY}`]);
  assert.equal(rows[0].cookie, freshToken());
  assert.equal(rows[0].userAgent, 'PlayTV/7.1.5');
  assert.equal(rows[0].format, 'dash');
  assert.equal(rows[1].altName, 'சனா டிவி');
  assert.equal(rows[1].region, 'Panruti;Cuddalore');
  assert.equal(rows[1].format, 'hls');
});

await check('M3U: a token in the URL moves into the cookie and leaves the URL canonical', () => {
  const rows = parseFeed(`#EXTINF:-1,Sun TV
https://jiotvmblive.cdn.jio.com/bpk-tv/Sun_TV_MOB/WDVLive/index.mpd?__hdnea__=st=1~exp=${future}~acl=/*~hmac=${HMAC}&x=1
`);
  assert.equal(rows[0].url, 'https://jiotvmblive.cdn.jio.com/bpk-tv/Sun_TV_MOB/WDVLive/index.mpd?x=1');
  assert.match(rows[0].cookie, /^__hdnea__=st=1~exp=/);
});

await check('M3U: RTMP, YouTube and nameless rows are dropped; duplicate URLs collapse', () => {
  const rows = parseFeed(`#EXTINF:-1,Local One
rtmp://edge.example/live/one
#EXTINF:-1,News Live
https://www.youtube.com/watch?v=abc
#EXTINF:-1,
https://example.test/nameless.m3u8
#EXTINF:-1,Sun TV
https://example.test/sun.m3u8
#EXTINF:-1,Sun TV HD
https://example.test/sun.m3u8
`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Sun TV');
});

await check('JSON: mpd_url and nested cookie source shape', () => {
  const rows = parseFeed(JSON.stringify([{ name: 'Test channel', mpd_url: 'https://jiotvpllive.cdn.jio.com/bpk-tv/A/WDVLive/index.mpd', headers: { cookie: freshToken() }, clearkey: `${KID}:${KEY}` }]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].format, 'dash');
  assert.equal(rows[0].cookie, freshToken());
  assert.deepEqual(rows[0].keys, [`${KID}:${KEY}`]);
});

await check('JSON: sportlink / jiostb shape', () => {
  const rows = parseFeed(JSON.stringify({
    channels: [{
      id: '1131', name: 'Vijay Super', logo: 'https://img/vs.jpg',
      stream_url: 'https://jiotvpllive.cdn.jio.com/bpk-tv/Vijay_Super_BTS/WDVLive/index.mpd',
      cookie: freshToken('/bpk-tv/Vijay_Super_BTS/WDVLive/*'),
      key_id: KID, key: KEY,
      sportlink: [`${KID}:${KEY}`, 'not-a-pair'],
      group: 'Movies', language: 'Tamil',
    }],
  }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Vijay Super');
  assert.equal(rows[0].language, 'Tamil');
  assert.equal(rows[0].group, 'Movies');
  assert.deepEqual(rows[0].keys, [`${KID}:${KEY}`]);
  assert.equal(rows[0].format, 'dash');
});

await check('JSON: jstr4web shape (array, keyId/key, no token)', () => {
  const rows = parseFeed(JSON.stringify([{ name: 'Star Vijay HD', id: '368', category: 'Tamil', url: 'https://jiotvmblive.cdn.jio.com/bpk-tv/Star_Vijay_HD_MOB/WDVLive/index.mpd', keyId: KID, key: KEY, logo: 'https://img/sv.png' }]));
  assert.equal(rows[0].cookie, '');
  assert.deepEqual(rows[0].keys, [`${KID}:${KEY}`]);
  assert.equal(rows[0].group, 'Tamil');
});

await check('parseFeed detects JSON by content even when the type says m3u', () => {
  assert.equal(parseFeed('[{"name":"A","url":"https://a.test/x.m3u8"}]', 'm3u').length, 1);
});

await check('parseJsonFeed rejects payloads that are not channel lists', () => {
  assert.throws(() => parseJsonFeed('not json'), /not valid JSON/);
  assert.throws(() => parseJsonFeed('{"ok":true}'), /no channel array/);
  assert.throws(() => parseFeed('   '), /empty/);
});

await check('small helpers', () => {
  assert.equal(detectFormat('https://a.test/live/x.m3u8?token=1'), 'hls');
  assert.equal(detectFormat('https://a.test/live/x.mpd'), 'dash');
  assert.equal(detectFormat('https://a.test/live/x'), 'other');
  assert.equal(stripStreamToken('https://a.test/x.mpd?__hdnea__=st=1~exp=2~acl=/*~hmac=ab').token.startsWith('__hdnea__='), true);
  assert.equal(normalizeCookie(`cookie: ${freshToken()}; other=1`), freshToken());
  assert.equal(normalizeCookie('garbage'), '');
});

/* ------------------------------------------------------------- categories */
console.log('categories');

await check('the category set is fixed', () => {
  assert.deepEqual(LIVE_CATEGORIES.map((entry) => entry.id), ['gec', 'news', 'movies', 'music', 'devotional', 'kids', 'sports', 'local', 'other']);
});

await check('names normalise to one channel across quality suffixes', () => {
  assert.equal(normalizeChannelName('Sun TV HD'), 'sun tv');
  assert.equal(normalizeChannelName('Sun TV (720p)'), 'sun tv');
  assert.equal(normalizeChannelName('SUN  TV'), 'sun tv');
  assert.equal(normalizeChannelName('Vijay TV'), 'star vijay');
  assert.equal(normalizeChannelName('Star Vijay HD'), 'star vijay');
  assert.notEqual(normalizeChannelName('Sun News'), normalizeChannelName('Sun TV'));
});

await check('Tamil detection: language, group, script, name', () => {
  assert.equal(isTamilChannel({ name: 'India TV', language: 'Tamil' }), true);
  assert.equal(isTamilChannel({ name: 'Sana TV', group: 'Tamil Local Channels' }), true);
  assert.equal(isTamilChannel({ name: 'Sana TV', altName: 'சனா டிவி' }), true);
  assert.equal(isTamilChannel({ name: 'NTC TV', region: 'Pattukkottai;Thanjavur' }), true);
  assert.equal(isTamilChannel({ name: 'Polimer News' }), true);
  assert.equal(isTamilChannel({ name: 'Star Plus HD', language: 'Hindi' }), false);
  assert.equal(isTamilChannel({ name: 'Maa TV', language: 'Telugu' }), false);
  assert.equal(isTamilChannel({ name: 'Raj News Malayalam', language: 'Malayalam' }), false, 'a stated language beats the name list');
  assert.equal(isTamilChannel({ name: 'KTV Bangla', language: 'Bengali' }), false);
});

await check('category classification', () => {
  assert.equal(classifyCategory({ name: 'Polimer News', group: 'Jio STB' }), 'news');
  assert.equal(classifyCategory({ name: 'J Movies', group: 'Movies' }), 'movies');
  assert.equal(classifyCategory({ name: 'Isaiaruvi', group: 'Music' }), 'music');
  assert.equal(classifyCategory({ name: 'Chutti TV', group: 'Tamil' }), 'kids');
  assert.equal(classifyCategory({ name: 'Star Sports 1 Tamil', group: 'Sports' }), 'sports');
  assert.equal(classifyCategory({ name: 'Shalom TV', group: 'Christian Devotional' }), 'devotional');
  assert.equal(classifyCategory({ name: 'Sana TV', group: 'PLC' }), 'local');
  assert.equal(classifyCategory({ name: 'Sun TV', group: 'Tamil' }), 'gec');
  assert.equal(classifyCategory({ name: 'Some Channel', group: 'Jio STB' }), 'other');
});

await check('featured order', () => {
  assert.ok(featuredRank('star vijay') < featuredRank('sun tv'));
  assert.ok(featuredRank('sun tv') < featuredRank('zzz unknown'));
});

/* -------------------------------------------------------------- catalogue */
console.log('catalogue');

const sources = [
  { sourceId: 'jio-stb', label: 'JioTV+ STB', order: 10 },
  { sourceId: 'manual', label: 'Manual', order: 9999 },
];
const docs = [
  { channelId: 'a1', sourceId: 'jio-stb', name: 'Sun TV', groupKey: 'sun tv', category: 'gec', tamil: true, url: 'https://jio.test/bpk-tv/Sun_TV_SD_BTS/WDVLive/index.mpd', format: 'dash' },
  { channelId: 'a2', sourceId: 'jio-stb', name: 'Sun TV HD', groupKey: 'sun tv', category: 'gec', tamil: true, url: 'https://jio.test/bpk-tv/Sun_TV_HD_BTS/WDVLive/index.mpd', format: 'dash', logo: 'https://jio.test/sun.png' },
  { channelId: 'b1', sourceId: 'jio-stb', name: 'Star Plus HD', groupKey: 'star plus', category: 'gec', tamil: false, url: 'https://jio.test/sp.mpd', format: 'dash' },
  { channelId: 'c1', sourceId: 'jio-stb', name: 'Hidden One', groupKey: 'hidden one', category: 'other', tamil: true, url: 'https://jio.test/h.mpd', hidden: true },
  { channelId: 'd1', sourceId: 'disabled', name: 'Gone Source', groupKey: 'gone source', category: 'other', tamil: true, url: 'https://x.test/g.m3u8' },
  { channelId: 'e1', sourceId: 'jio-stb', name: 'Polimer News', groupKey: 'polimer news', category: 'news', tamil: true, url: 'https://jio.test/pn.mpd', format: 'dash', altName: 'பாலிமர்' },
  { channelId: 'm1', sourceId: 'manual', name: 'My Stream', groupKey: 'my stream', category: 'other', tamil: true, url: 'https://manual.test/my.m3u8', format: 'hls' },
];

await check('one card per name; best stream first; the lead stream names the card', () => {
  const { groups, totalVariants } = buildCatalogue(docs, sources);
  assert.equal(totalVariants, 5);
  assert.deepEqual(groups.map((group) => group.id), ['sun tv', 'polimer news', 'manual:my stream', 'star plus']);
  const sun = groups[0];
  assert.deepEqual(sun.variants.map((variant) => variant.channelId), ['a2', 'a1'], 'HD before SD');
  assert.equal(sun.name, 'Sun TV HD');
  assert.equal(sun.logo, 'https://jio.test/sun.png');
  assert.equal(sun.tamil, true);
  assert.deepEqual(sun.categories, ['gec']);
  // A variant only carries its own name when the feed named it differently.
  assert.equal(sun.variants[0].name, undefined);
  assert.equal(sun.variants[1].name, 'Sun TV');
  assert.deepEqual(sun.variants.map((variant) => variant.sourceId), ['jio-stb', 'jio-stb']);
  assert.equal(groups[3].tamil, false);
});

await check('hidden rows and rows of sources that are not active never reach a viewer', () => {
  const { groups } = buildCatalogue(docs, sources);
  assert.equal(groups.some((group) => group.id === 'hidden one'), false);
  assert.equal(groups.some((group) => group.id === 'gone source'), false);
});

await check('category counts and search (English + Tamil)', () => {
  const { groups } = buildCatalogue(docs, sources);
  const counts = Object.fromEntries(countCategories(groups).map((entry) => [entry.id, entry.count]));
  assert.equal(counts.gec, 2);
  assert.equal(counts.news, 1);
  assert.equal(counts.other, 1);
  assert.equal(groupMatches(groups[1], 'polimer'), true);
  assert.equal(groupMatches(groups[1], 'பாலிமர்'), true);
  assert.equal(groupMatches(groups[1], 'sun'), false);
});

await check('landing picks the first featured Tamil card', () => {
  const { groups } = buildCatalogue(docs, sources);
  assert.equal(pickLandingGroup(groups).id, 'sun tv');
  assert.equal(pickLandingGroup([]), null);
});

await check('quality rank: the name wins, the URL path is the fallback', () => {
  assert.equal(variantQualityRank({ name: 'Sansad TV HD', url: 'https://j.test/a/index.mpd' }), 2);
  assert.equal(variantQualityRank({ name: 'Sansad TV SD', url: 'https://j.test/a/index.mpd' }), 1);
  assert.equal(variantQualityRank({ name: 'DD Tamil HD (1080p)', url: 'https://j.test/a.m3u8' }), 3);
  assert.equal(variantQualityRank({ name: 'History TV18', url: 'https://j.test/bpk-tv/History_TV18_SD_BTS/WDVLive/index.mpd' }), 1);
  assert.equal(variantQualityRank({ name: 'History TV18', url: 'https://j.test/bpk-tv/History_HD_BTS/WDVLive/index.mpd' }), 2);
  assert.equal(variantQualityRank({ name: 'Sun TV', url: 'https://j.test/sun.m3u8' }), 0);
  assert.equal(variantQualityRank({ name: 'Zee Cinema', url: 'https://j.test/bpk-tv/ZeeCinemaHD_BTS/WDVLive/index.mpd' }), 0, 'HD glued to a word is not a quality mark');
});

await check('a card never mixes sources: a hand-added stream is its own card', () => {
  const { groups } = buildCatalogue([
    { channelId: 'f1', sourceId: 'jio-stb', name: 'Sun TV HD', groupKey: 'sun tv', category: 'gec', tamil: true, url: 'https://jio.test/sun.mpd', format: 'dash' },
    { channelId: 'm1', sourceId: 'manual', name: 'Sun TV', groupKey: 'sun tv', category: 'gec', tamil: true, url: 'https://manual.test/sun.m3u8', format: 'hls' },
  ], [{ sourceId: 'jio-stb', label: 'JioTV+ STB', order: 10 }, { sourceId: 'manual', label: 'Manual', order: 9999 }]);
  assert.deepEqual(groups.map((group) => group.id).sort(), ['manual:sun tv', 'sun tv']);
  for (const group of groups) assert.equal(new Set(group.variants.map((variant) => variant.sourceId)).size, 1);

  // Two sources passed in by mistake still get separate, uniquely keyed cards.
  const two = buildCatalogue([
    { channelId: 'f1', sourceId: 'jio-stb', name: 'Sun TV', groupKey: 'sun tv', category: 'gec', tamil: true, url: 'https://jio.test/sun.mpd', format: 'dash' },
    { channelId: 'o1', sourceId: 'open', name: 'Sun TV', groupKey: 'sun tv', category: 'gec', tamil: true, url: 'https://open.test/sun.m3u8', format: 'hls' },
  ], [{ sourceId: 'jio-stb', label: 'JioTV+ STB', order: 10 }, { sourceId: 'open', label: 'Open', order: 50 }]);
  assert.deepEqual(two.groups.map((group) => group.id).sort(), ['sun tv', 'sun tv@open']);
  assert.equal(featuredRank('manual:sun tv'), featuredRank('sun tv'), 'a hand-added Sun TV still counts as featured');
  assert.equal(featuredRank('sun tv@open'), featuredRank('sun tv'));
});

/* ------------------------------------------------------------------ sync */
console.log('sync');

await check('channel id is stable per source + canonical URL', () => {
  const first = channelIdFor('jio-stb', 'https://a.test/x.mpd');
  assert.equal(first, channelIdFor('jio-stb', 'https://a.test/x.mpd'));
  assert.notEqual(first, channelIdFor('open', 'https://a.test/x.mpd'));
  assert.match(first, /^jio-stb-[0-9a-f]{16}$/);
});

await check('deriveChannelFields honours the source Tamil mode', () => {
  const row = { name: 'Star Plus HD', group: 'Hindi', language: 'Hindi' };
  assert.equal(deriveChannelFields(row, '').tamil, false);
  assert.equal(deriveChannelFields(row, 'hint').tamil, true);
  assert.equal(deriveChannelFields(row, 'filter').tamil, false);
  assert.equal(deriveChannelFields({ name: 'Sun TV', group: 'Tamil' }, '').category, 'gec');
});

await check('prepareEntries: Tamil filter, and keyless Jio DASH is not stored', () => {
  const rows = [
    { name: 'Sun TV', url: 'https://open.test/sun.m3u8', format: 'hls', keys: [] },
    { name: 'Star Plus', url: 'https://open.test/sp.m3u8', format: 'hls', keys: [] },
    { name: 'Vijay Super', url: 'https://jiotvpllive.cdn.jio.com/bpk-tv/Vijay_Super_BTS/WDVLive/index.mpd', format: 'dash', keys: [] },
    { name: 'Star Vijay', url: 'https://jiotvmblive.cdn.jio.com/bpk-tv/Star_Vijay_MOB/WDVLive/index.mpd', format: 'dash', keys: [`${KID}:${KEY}`] },
    { name: 'Open Dash', url: 'https://open.test/od.mpd', format: 'dash', keys: [] },
  ];
  const all = prepareEntries(rows, {});
  assert.deepEqual(all.map((entry) => entry.name), ['Sun TV', 'Star Plus', 'Star Vijay', 'Open Dash']);
  const filtered = prepareEntries(rows, { tamil: 'filter' });
  assert.deepEqual(filtered.map((entry) => entry.name), ['Sun TV', 'Star Vijay']);
  assert.equal(prepareEntries(rows, { tamil: 'hint' }).every((entry) => entry.tamil), true);
});

await check('seed sources: unique ids, https only, one default — a Jio feed; no mobile / web feed', () => {
  const ids = SEED_SOURCES.map((source) => source.sourceId);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(SEED_SOURCES.every((source) => /^https:\/\//.test(source.url)));
  assert.deepEqual(REMOVED_SOURCE_IDS, ['jio-mobile', 'jio-web'], 'the removed feeds are named once, in one place');
  assert.ok(!ids.some((id) => REMOVED_SOURCE_IDS.includes(id)), 'the mobile and web Jio feeds are gone');
  assert.ok(ids.includes('jio-lodalahsun'), 'the lodalahsun host is a default source');
  assert.ok(!('active' in SEED_SOURCES[0]), 'seeds no longer carry an active flag: every source is on');
  const fallback = SEED_SOURCES.find((source) => source.sourceId === DEFAULT_SOURCE_ID);
  assert.ok(fallback, 'the default is one of the seeds');
  assert.equal(fallback.jio, true, 'the default source is a Jio feed');
  assert.ok(SEED_SOURCES.every((source) => typeof source.note === 'string' && source.note.length > 0), 'every source says what it is');
  assert.equal(sourceIdFromLabel('Tamil Local Cable'), 'tamil-local-cable');
});

await check('M3U: the lodalahsun shape (KODIPROP stream_headers carry the user-agent and the cookie)', () => {
  const rows = parseFeed(`#EXTM3U
#EXTINF:-1 tvg-id="167" tvg-name="Zee TV HD" tvg-logo="https://img/zee.jpg" group-title="Entertainment", Zee TV HD
#KODIPROP:inputstream.adaptive.manifest_type=mpd
#KODIPROP:inputstream.adaptive.license_type=clearkey
#KODIPROP:inputstream.adaptive.license_key=${KID}:${KEY},${'b'.repeat(32)}:${'c'.repeat(32)}
#KODIPROP:inputstream.adaptive.stream_headers=User-Agent=PlayTV/7.1.5 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7&Cookie=${freshToken('/bpk-tv/ZeeTVHD_BTS/WDVLive/*')}
#EXTVLCOPT:http-user-agent=PlayTV/7.1.5 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7
#EXTVLCOPT:http-cookie=${freshToken('/bpk-tv/ZeeTVHD_BTS/WDVLive/*')}
#EXTHTTP:{"cookie":"${freshToken('/bpk-tv/ZeeTVHD_BTS/WDVLive/*')}"}
https://jiotvpllive.cdn.jio.com/bpk-tv/ZeeTVHD_BTS/WDVLive/index.mpd
`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'Zee TV HD');
  assert.equal(rows[0].format, 'dash');
  assert.equal(rows[0].userAgent, 'PlayTV/7.1.5 (Linux;Android 8.1.0) ExoPlayerLib/2.11.7');
  assert.match(rows[0].cookie, /^__hdnea__=st=/);
  assert.deepEqual(rows[0].keys, [`${KID}:${KEY}`, `${'b'.repeat(32)}:${'c'.repeat(32)}`], 'every kid:key pair on the line is kept');
  const kept = prepareEntries(rows, { type: 'm3u' });
  assert.equal(kept.length, 1, 'a keyed Jio DASH row is stored');
});

/* --------------------------------------------------------------- jio bits */
console.log('jio');

await check('token helpers', () => {
  assert.equal(normalizeJioCookie(`https://x.test/a.mpd?__hdnea__=st=1~exp=${future}~acl=/*~hmac=${HMAC}`), `__hdnea__=st=1~exp=${future}~acl=/*~hmac=${HMAC}`);
  assert.equal(isJioCookieValid(freshToken()), true);
  assert.equal(isJioCookieValid(staleToken), false);
  assert.equal(isJioCookieValid(freshToken(), 2 * 3600_000), false);
  assert.equal(isScopedJioCookie(freshToken('/bpk-tv/A/WDVLive/*')), true);
  assert.equal(isScopedJioCookie(freshToken()), false);
  assert.equal(isJioChannel({ url: 'https://jiotvmblive.cdn.jio.com/bpk-tv/A/WDVLive/index.mpd' }), true);
  assert.equal(isJioChannel({ url: 'https://stream.ottlive.co.in/sanatv/index.m3u8' }), false);
});

await check('appendJioCookieToUrl replaces an old token and keeps other query fields', () => {
  const url = appendJioCookieToUrl('https://jio.test/a.mpd?x=1&__hdnea__=st=old', freshToken());
  assert.equal(url, `https://jio.test/a.mpd?x=1&${freshToken()}`);
});

await check('rendition key ignores the token', () => {
  assert.equal(jioRenditionKey('https://jiotvmblive.cdn.jio.com/bpk-tv/A_MOB/WDVLive/index.mpd?__hdnea__=x'), 'jiotvmblive.cdn.jio.com/bpk-tv/A_MOB/WDVLive/index.mpd');
  assert.equal(isJioCdnUrl('https://jiotvpllive.cdn.jio.com/a.mpd'), true);
  assert.equal(isJioCdnUrl('https://example.test/a.mpd'), false);
});

/* ---------------------------------------------------------------- resolve */
console.log('resolve');

await check('relay decision: only what a browser cannot do itself', () => {
  assert.equal(needsRelay({ url: 'https://a.test/x.m3u8' }), false);
  assert.equal(needsRelay({ url: 'http://a.test/x.m3u8' }), true);
  assert.equal(needsRelay({ url: 'https://a.test/x.m3u8', userAgent: 'X' }), true);
  assert.equal(needsRelay({ url: 'https://a.test/x.m3u8', referer: 'https://ref.test/' }), true);
  assert.equal(needsRelay({ url: 'https://a.test/x.m3u8', headers: { drmlicense: 'a:b' } }), false);
  assert.equal(needsRelay({ url: 'https://a.test/x.m3u8', headers: { 'x-api-key': 'k' } }), false, 'a custom header can go direct');
  assert.equal(needsRelay({ url: 'https://a.test/x.m3u8', forceProxy: true }), true);
  assert.equal(needsRelay({ url: 'https://jiotvmblive.cdn.jio.com/bpk-tv/A/WDVLive/index.mpd' }), false, 'Jio must stay browser-direct');
});

await check('relay URL carries the headers the browser cannot send', () => {
  const relay = buildRelayUrl('https://a.test/x.m3u8', { cookie: 'c=1', userAgent: 'UA', referer: 'https://ref.test/', headers: { 'x-api-key': 'k' } });
  const params = new URLSearchParams(relay.split('?')[1]);
  assert.equal(params.get('u'), 'https://a.test/x.m3u8');
  assert.equal(params.get('ck'), 'c=1');
  assert.equal(params.get('ua'), 'UA');
  assert.equal(params.get('ref'), 'https://ref.test/');
  assert.deepEqual(JSON.parse(params.get('hd')), { 'x-api-key': 'k' });
});

/* ----------------------------------------------------------------- policy */
console.log('policy');

const segment = (uri) => ({ uris: [uri], headers: { 'User-Agent': 'x', Referer: 'y', Cookie: 'z', 'X-Ok': '1' } });

await check('ClearKey pairs from a list, from keyId/key and from headers', () => {
  assert.deepEqual(buildClearKeys({ licenseKey: `${KID}:${KEY}` }), { [KID]: KEY });
  assert.deepEqual(buildClearKeys({ licenseKey: `${KID}:${KEY},08003491469e5a83890346f69a395e71:760d6812454d25a9249e3ad1bdf5ebf7` }), {
    [KID]: KEY, '08003491469e5a83890346f69a395e71': '760d6812454d25a9249e3ad1bdf5ebf7',
  });
  assert.deepEqual(buildClearKeys({ keyId: KID, key: KEY }), { [KID]: KEY });
  assert.deepEqual(buildClearKeys({ headers: { drmlicense: `${KID}:${KEY}` } }), { [KID]: KEY });
  assert.deepEqual(buildClearKeys({}), {});
});

await check('DRM: keys win; a licence URL becomes a server', () => {
  assert.deepEqual(buildLiveDrm({ licenseKey: `${KID}:${KEY}` }), { clearKeys: { [KID]: KEY } });
  assert.deepEqual(buildLiveDrm({ licenseUrl: 'https://lic.test/wv', licenseType: 'widevine' }), { servers: { 'com.widevine.alpha': 'https://lic.test/wv' } });
  assert.deepEqual(buildLiveDrm({}), {});
});

await check('open HLS: direct first, one relay recovery, then terminal', async () => {
  const policy = createLiveTvPolicy({ channelId: 'c', name: 'Sana TV', url: 'https://a.test/sana.m3u8', format: 'hls' }, { origin: 'https://app.test' });
  const source = await policy.resolve();
  assert.equal(source.url, 'https://a.test/sana.m3u8');
  assert.equal(source.kind, 'hls');
  assert.equal(policy.hasRecovery(), true);
  const recovered = await policy.recover({ error: { code: 1001 } });
  assert.equal(recovered.retry, 'reload');
  const relayed = await policy.resolve();
  assert.ok(relayed.url.startsWith('/api/live-proxy?u='));
  assert.equal(policy.hasRecovery(), false);
  assert.equal(policy.isTerminal({ code: 1001, data: ['u', 403, 'Forbidden'] }), true);
  assert.equal(policy.isTerminal({ code: 1001, data: ['u', 500, 'Server Error'] }), false, 'a 500 is not a dead end');
});

await check('http:// rows start on the relay (mixed content)', async () => {
  const policy = createLiveTvPolicy({ channelId: 'c', url: 'http://a.test/x.m3u8', format: 'hls' }, { origin: 'https://app.test' });
  const source = await policy.resolve();
  assert.ok(source.url.startsWith('/api/live-proxy?u='));
  assert.equal(policy.hasRecovery(), false);
});

await check('direct requests never carry headers a browser forbids', async () => {
  const policy = createLiveTvPolicy({ channelId: 'c', url: 'https://a.test/x.m3u8', format: 'hls', headers: { 'x-api-key': 'k', drmlicense: 'a:b' } }, { origin: 'https://app.test' });
  const source = await policy.resolve();
  const request = segment('https://a.test/seg-1.ts');
  source.http.requestFilter(1, request, {});
  assert.equal(request.uris[0], 'https://a.test/seg-1.ts');
  assert.equal(request.headers['User-Agent'], undefined);
  assert.equal(request.headers.Referer, undefined);
  assert.equal(request.headers.Cookie, undefined);
  assert.equal(request.headers['x-api-key'], 'k');
  assert.equal(request.headers.drmlicense, undefined);
});

await check('relay responses are unwrapped so relative URLs resolve upstream', async () => {
  const policy = createLiveTvPolicy({ channelId: 'c', url: 'https://a.test/x.m3u8', format: 'hls', forceProxy: true }, { origin: 'https://app.test' });
  const source = await policy.resolve();
  const response = { uri: 'https://app.test/api/live-proxy?u=https%3A%2F%2Fa.test%2Fx.m3u8', headers: {} };
  source.http.responseFilter(0, response);
  assert.equal(response.uri, 'https://a.test/x.m3u8');
});

await check('Jio: fresh token is attached to manifest and segments; no token is a hard error', async () => {
  const url = 'https://jiotvmblive.cdn.jio.com/bpk-tv/Star_Vijay_HD_MOB/WDVLive/index.mpd';
  const policy = createLiveTvPolicy({ channelId: 'j', name: 'Star Vijay HD', url, format: 'dash', cookie: freshToken(), licenseKey: `${KID}:${KEY}` }, { origin: 'https://app.test' });
  const source = await policy.resolve();
  assert.ok(source.url.includes(freshToken()));
  assert.equal(source.kind, 'dash');
  assert.deepEqual(source.drm.clearKeys, { [KID]: KEY });
  const request = segment('https://jiotvmblive.cdn.jio.com/bpk-tv/Star_Vijay_HD_MOB/WDVLive/seg-1.m4s');
  source.http.requestFilter(1, request, {});
  assert.ok(request.uris[0].includes(freshToken()), 'a site-wide token must reach every segment');
  const relative = segment('seg-2.m4s');
  source.http.requestFilter(1, relative, {});
  assert.ok(relative.uris[0].startsWith('https://jiotvmblive.cdn.jio.com/bpk-tv/Star_Vijay_HD_MOB/WDVLive/seg-2.m4s?'));

  const tokenless = createLiveTvPolicy({ channelId: 'j', url, format: 'dash', cookie: '' }, { origin: 'https://app.test', fetchImpl: async () => ({ ok: false, json: async () => ({ ok: false }) }) });
  await assert.rejects(() => tokenless.resolve(), /No current Jio token/);
});

await check('Jio: a path-scoped token is only added where the URL has none', async () => {
  const scoped = freshToken('/bpk-tv/A_BTS/WDVLive/*');
  const policy = createLiveTvPolicy({ channelId: 'j', url: 'https://jiotvpllive.cdn.jio.com/bpk-tv/A_BTS/WDVLive/index.mpd', format: 'dash', cookie: scoped }, { origin: 'https://app.test' });
  const source = await policy.resolve();
  const signed = segment(`https://jiotvpllive.cdn.jio.com/bpk-tv/A_BTS/WDVLive/seg.m4s?__hdnea__=st=other`);
  source.http.requestFilter(1, signed, {});
  assert.ok(signed.uris[0].endsWith('__hdnea__=st=other'), 'an already signed segment keeps its own token');
  const unsigned = segment('https://jiotvpllive.cdn.jio.com/bpk-tv/A_BTS/WDVLive/seg2.m4s');
  source.http.requestFilter(1, unsigned, {});
  assert.ok(unsigned.uris[0].includes(scoped));
});

await check('Jio: a 451 (wrong region) skips the token refresh and goes straight to the relay', async () => {
  const url = 'https://jiotvmblive.cdn.jio.com/bpk-tv/Sun_TV_MOB/WDVLive/index.mpd';
  const calls = [];
  const fetchImpl = async (path) => { calls.push(path); return { ok: true, json: async () => ({ ok: true, cookie: freshToken() }) }; };
  const policy = createLiveTvPolicy({ channelId: 'j', url, format: 'dash', cookie: freshToken(), licenseKey: `${KID}:${KEY}` }, { origin: 'https://app.test', fetchImpl });
  await policy.resolve();
  assert.equal(calls.length, 0);
  const recovered = await policy.recover({ error: { code: 1001, data: ['u', 451, 'Unavailable For Legal Reasons'] } });
  assert.match(recovered.message, /relay/i);
  const relayed = await policy.resolve();
  assert.ok(relayed.url.startsWith('/api/live-proxy?u='));
  assert.equal(calls.length, 0, 'no token refresh was spent on a geo-block');
  assert.equal(policy.hasRecovery(), false);
  assert.equal(policy.isTerminal({ code: 1001, data: ['u', 451, 'geo'] }), true);
});

await check('Jio: a stale token is refreshed from the server, then the relay is the last recovery', async () => {
  const url = 'https://jiotvmblive.cdn.jio.com/bpk-tv/Sun_TV_MOB/WDVLive/index.mpd';
  const calls = [];
  const fetchImpl = async (path) => {
    calls.push(path);
    return { ok: true, json: async () => ({ ok: true, cookie: freshToken(), tokenSource: 'feed:jio-mobile', channel: { licenseKey: `${KID}:${KEY}`, url } }) };
  };
  const policy = createLiveTvPolicy({ channelId: 'j', url, format: 'dash', cookie: staleToken, licenseKey: '' }, { origin: 'https://app.test', fetchImpl });
  const first = await policy.resolve();
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith('/api/live/resolve?channelId=j&refresh=1'));
  assert.ok(first.url.includes(freshToken()));
  assert.deepEqual(first.drm.clearKeys, { [KID]: KEY });

  assert.equal(policy.hasRecovery(), true);
  await policy.recover({ error: { code: 1001, data: ['u', 403, 'x'] } });
  const second = await policy.resolve({ force: true });
  assert.equal(calls.length, 2, 'the recovery asks the server for a new token');
  assert.equal(second.url.startsWith('/api/live-proxy?u='), false, 'still direct after a token refresh');
  await policy.recover({ error: { code: 1001, data: ['u', 403, 'x'] } });
  const third = await policy.resolve();
  assert.ok(third.url.startsWith('/api/live-proxy?u='), 'the last recovery is the server relay');
  assert.equal(policy.hasRecovery(), false);
  assert.equal(policy.isTerminal({ code: 1001, data: ['u', 451, 'geo'] }), true);
});

/* ------------------------------------------------------------- structure */
console.log('structure');

await check('the health / probe / attestation / V2 code is gone', () => {
  for (const gone of [
    'lib/live/health.js', 'lib/live/probe.js', 'lib/live/healthSweep.js', 'lib/live/jioAccessIndex.js', 'lib/live/registry.js',
    'lib/live/v2', 'lib/live/ingest', 'lib/live/pipeline', 'lib/live/playback', 'lib/live/read', 'lib/live/tokens',
    'lib/liveTv.js', 'lib/liveService.js', 'lib/liveAutoSync.js', 'lib/liveCatalogs.js',
    'app/api/live/v2', 'app/api/live-cert', 'app/api/live-pocket', 'app/api/live-service', 'app/api/live-jio',
    'app/api/live/admin/health', 'app/api/live/admin/rebuild', 'app/api/live/admin/check',
    'app/api/admin/tv', 'app/api/admin/health',
    'components/live/v2', 'components/live/hooks/useV2Mode.js', 'components/admin/HealthTab.js', 'components/admin/AdminLivePreview.jsx',
  ]) {
    assert.equal(exists(gone), false, `${gone} must stay deleted`);
  }
});

await check('no source file still imports a deleted module', () => {
  const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(rel);
    return /\.(js|jsx|mjs|cjs)$/.test(entry.name) ? [rel] : [];
  });
  const files = ['app', 'components', 'lib', 'scripts'].flatMap(walk).filter((file) => !file.startsWith('scripts/live/test-live-pipeline'));
  const banned = /@\/lib\/(liveTv|liveService|liveAutoSync|liveCatalogs|live\/(health|probe|healthSweep|jioAccessIndex|registry|v2|ingest|pipeline|playback|read|tokens|preview|catalogRules|catalogOrder|adminBrowse|manualChannel|sourceBrowse))/;
  const hits = files.filter((file) => banned.test(read(file)));
  assert.deepEqual(hits, []);
});

await check('the player shell keeps its zap, PiP and framing contracts', () => {
  const shell = read('components/live/Player.jsx');
  for (const needle of ['onPrev={hasZap ? onPrev : undefined}', 'onNext={hasZap ? onNext : undefined}', "aspect: fill ? 'fill' : undefined", 'pipOnHide', 'mediaSession: {', "artist: 'JaSH Vibes Live'", 'onPrev: hasZap', "'aspect-video w-full jvp-live-frame'", 'jvp-live-fill h-full min-h-0 w-full', "'jvp-live-box'"]) {
    assert.ok(shell.includes(needle), `Player.jsx must keep ${needle}`);
  }
  assert.ok(!/\baspect=/.test(shell));
  const css = read('app/globals.css');
  assert.ok(/\.jvp-live-fill\s*\{\s*container-type:\s*size/.test(css), 'the desktop frame measures its column');
  assert.ok(/\.jvp-live-fill\s*>\s*\.jvp-live-box\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/.test(css), 'and stays the largest 16:9 box in it');
  assert.ok(!/TvMode|TV Mode|useTvMode/.test(read('components/live/LivePage.jsx')));
});

await check('every source is on, one is the default, and a switch is always manual', () => {
  const on = [
    { sourceId: 'a', enabled: true, isDefault: false, order: 10, label: 'A' },
    { sourceId: 'b', enabled: true, isDefault: true, order: 20, label: 'B' },
    { sourceId: 'c', enabled: false, isDefault: false, order: 30, label: 'C' },
  ];
  assert.equal(pickSource(on, '').sourceId, 'b', 'no choice: the default');
  assert.equal(pickSource(on, 'a').sourceId, 'a', 'the viewer may ask for any source that is on');
  assert.equal(pickSource(on, 'c').sourceId, 'b', 'a source that is off is never shown');
  assert.equal(pickSource(on, 'gone').sourceId, 'b', 'an unknown source falls back to the default');
  assert.equal(pickSource([], 'a'), null);
  assert.equal(pickSource([{ sourceId: 'x', enabled: true, order: 1, label: 'X' }], '').sourceId, 'x', 'no default marked: the first one');
  assert.deepEqual(clientSources(on).map((source) => source.id), ['a', 'b', 'c', 'manual']);

  const sourcesRoute = read('app/api/live/admin/sources/route.js');
  assert.ok(!/orderedIds/.test(sourcesRoute), 'the fail-over order control is gone');
  assert.ok(sourcesRoute.includes('body.enabled === false && before.isDefault === true'), 'the default source cannot be turned off');
  assert.ok(sourcesRoute.includes('isDefault: true'), 'the admin picks the default by hand');
  const channelsRoute = read('app/api/live/channels/route.js');
  assert.ok(channelsRoute.includes('pickSource(all, requestedId)'), 'the page shows one source: the one asked for, or the default');
  assert.ok(read('lib/live/jioToken.js').includes('LiveSource.find({ enabled: true, jio: true })'));
  assert.ok(/export async function ensureDefaultSource\(\) \{[\s\S]*?await dropRemovedSources\(\)/.test(read('lib/live/sync.js')),
    'a database that still has a removed feed drops it before every source is switched on');
  const panel = read('components/admin/LiveSourceManager.js');
  assert.ok(panel.includes('Make default') && panel.includes('Turn off'));
  assert.ok(!/orderedIds|Play earlier|Play later/.test(panel));
  // The page never changes source by itself: only the switcher and the error
  // screen's buttons do, and the error screen only offers them.
  const page = read('components/live/LivePage.jsx');
  assert.ok(page.includes('onPickAlternative') && page.includes('chooseSource'));
  assert.ok(!/useEffect[\s\S]{0,400}chooseSource\(/.test(page.replace(/\/\/.*$/gm, '')), 'no effect switches source on its own');
});

await check('manual fallback: the same channel on the other sources, best stream each', () => {
  const sources = [{ sourceId: 'a', label: 'A' }, { sourceId: 'b', label: 'B' }, { sourceId: 'c', label: 'C' }];
  const target = { channelId: 'a-1', sourceId: 'a', name: 'Sun TV HD', groupKey: 'sun tv' };
  const rows = [
    { channelId: 'a-2', sourceId: 'a', name: 'Sun TV SD', groupKey: 'sun tv', url: 'https://x/sd.mpd', format: 'dash' },
    { channelId: 'b-1', sourceId: 'b', name: 'Sun TV', groupKey: 'sun tv', url: 'https://x/b_sd.mpd', format: 'dash' },
    { channelId: 'b-2', sourceId: 'b', name: 'Sun TV HD', groupKey: 'sun tv', url: 'https://x/b_hd.mpd', format: 'dash' },
    { channelId: 'b-3', sourceId: 'b', name: 'Sun TV', groupKey: 'sun tv', url: '', format: 'dash' },
    { channelId: 'b-4', sourceId: 'b', name: 'Sun TV', groupKey: 'sun tv', url: 'https://x/h.mpd', hidden: true },
    { channelId: 'c-1', sourceId: 'c', name: 'Sun TV', groupKey: 'sun tv', url: 'https://x/c.m3u8', format: 'hls' },
    { channelId: 'c-2', sourceId: 'c', name: 'Vijay TV', groupKey: 'vijay tv', url: 'https://x/v.m3u8', format: 'hls' },
    { channelId: 'd-1', sourceId: 'd', name: 'Sun TV', groupKey: 'sun tv', url: 'https://x/d.m3u8', format: 'hls' },
  ];
  const alternatives = buildAlternatives(rows, target, sources);
  assert.deepEqual(alternatives.map((item) => item.sourceId), ['b', 'c'], 'one row per other source that is on, in list order');
  assert.equal(alternatives[0].channelId, 'b-2', 'the best stream of that source');
  assert.equal(alternatives[0].label, 'B');
  assert.deepEqual(buildAlternatives([], target, sources), []);
  assert.deepEqual(buildAlternatives(rows, { channelId: 'z', sourceId: 'a', name: 'Nobody', groupKey: '' }, sources), []);
});

await check('the catalogue and resolve routes carry no admission gate', () => {
  for (const file of ['app/api/live/channels/route.js', 'app/api/live/resolve/route.js', 'app/api/live/hero/route.js']) {
    const code = read(file);
    assert.ok(!/eligibleLiveVariant|playbackHealth|healthGated|VALIDATION_REQUIRED/.test(code), `${file} must not gate on health`);
  }
});

console.log(`\n${passed} passed, ${process.exitCode ? 'with failures' : '0 failed'} — live pipeline OK.`);
