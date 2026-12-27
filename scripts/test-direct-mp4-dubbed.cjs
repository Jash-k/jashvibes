'use strict';
const assert = require('node:assert/strict');
const originalFetch = global.fetch;
const calls = [];
const root = 'https://isaidubmovies.com';
const series = '/movie/harry-potter-and-the-philosophers-stone-2026-tamil-dubbed-web-series/';
const movie = '/movie/the-trust-2026-tamil-dubbed-movie/';
function response(html, url, status = 200, headers = {}) { const r = new Response(html, { status, headers }); Object.defineProperty(r, 'url', { value: url }); return r; }
global.fetch = async input => {
  const url = String(input); calls.push(url); const u = new URL(url);
  if (/github|mv_vault|mv_scrapper/i.test(url)) throw Error('repository requested');
  if (url === root + series) return response('<div class="line">Harry Potter and the Philosophers Stone (2026)</div><a href="/movie/hp-season-01/">Season 01</a><a href="/movie/hp-season-02/">Season 02</a>', url);
  if (url === root + '/movie/hp-season-01/') return response('<a href="/movie/hp-season-01-1080p-hd/">1080p</a><a href="/movie/hp-season-01-720p-hd/">720p</a>', url);
  if (u.hostname === 'isaidubmovies.com' && /\/movie\/hp-season-01-(?:1080p|720p)-hd\/$/.test(u.pathname)) {
    const quality = u.pathname.includes('1080p') ? '1080p' : '720p';
    return response(`<a href="/download/page/${quality === '1080p' ? '11' : '21'}/">Season 01 Epi 01 ${quality}</a><a href="/download/page/12/">Season 01 Epi 02 ${quality}</a>`,url);
  }
  if (url === root + '/movie/hp-season-02/') throw Error('wrong season must never be fetched');
  if (url === root + movie) return response('<div class="line">The Trust (2026)</div><a href="/movie/trust-original/">Original</a>',url);
  if (url === root + '/movie/trust-original/') return response('<a href="/movie/trust-720p-hd/">720p</a>',url);
  if (url === root + '/movie/trust-720p-hd/') return response('<a href="/download/page/31/">720p</a>',url);
  if (u.hostname === 'dub.onestream.today' && /^\/stream\/video\/\d+$/.test(u.pathname)) return response(`<video><source src="https://download.isaidub.dad/download.php?url=https%3A%2F%2Fs02.dubshare.one%2F${u.pathname.split('/').pop()}.mp4&amp;stream=1"></video>`,url);
  if (u.hostname === 'isaidubmovies.com') return response('',url,404);
  throw Error(`Unexpected host: ${url}`);
};
(async () => {
  const {searchDubbed,resolveDubbed} = await import('../lib/moviesda/dubbed.js');
  const url = await searchDubbed('Harry Potter and the Philosopher\'s Stone',2026,'series');
  assert.equal(url,root+series,'apostrophe variant matches the exact title');
  assert.equal(await searchDubbed('Harry Potter',2026,'series',{tmdbId:224377,season:1}),root+series,'the verified series uses its season subtitle');
  assert.equal(await searchDubbed('Harry Potter',2027,'series',{imdbId:'tt13918446',season:1}),root+series,'verified identity still works when the metadata year differs');
  assert.equal(await searchDubbed('Harry Potter',2026,'series',{season:1}),root+series,'the exact series title and year work if identifiers are missing');
  assert.equal(await searchDubbed('Harry Potter',2026,'series',{tmdbId:999999,season:1}),null,'a different TMDB identity must not receive the alias');
  assert.equal(await searchDubbed('Harry Potter',2026,'series',{tmdbId:224377,imdbId:'tt0000001',season:1}),null,'conflicting identifiers must not receive the alias');
  assert.equal(await searchDubbed('Harry Potter',2026,'series',{tmdbId:224377,season:2}),null,'a season-one alias must not be used for season two');
  assert.equal(await searchDubbed('Harry Potter',2026,'movie',{tmdbId:224377,season:1}),null,'a movie must not use the series alias');
  const probe = async () => ({ health:'ok', sizeBytes:12345 });
  const r = await resolveDubbed(url,{type:'series',season:1,episode:1,probe});
  assert.deepEqual(r.mp4s.map(x=>x.quality),['1080p','720p']);
  assert.ok(r.mp4s.every(x=>x.exact && x.episode===1 && x.health==='ok'));
  assert.ok(!calls.some(x=>x.includes('/stream/video/12')),'another episode must not be resolved');
  const absent = await resolveDubbed(url,{type:'series',season:1,episode:99,probe});
  assert.equal(absent.mp4s.length,0,'never substitute a different episode');
  const film = await searchDubbed('The Trust',2026,'movie');
  assert.equal(film,root+movie);
  const f = await resolveDubbed(film,{type:'movie',probe});
  assert.equal(f.mp4s.length,1); assert.equal(f.mp4s[0].quality,'720p');
  assert.equal(await searchDubbed('The Trust',2025,'movie'),null,'do not match a different year');
  assert.ok(!calls.some(x=>/github|mv_vault|mv_scrapper/i.test(x)),'no repository dependency');
  console.log('PASS dubbed Direct MP4: independent title search, exact season/episode, current movie and series layouts, direct media and year safety');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{global.fetch=originalFetch;});
