'use strict';
const assert = require('node:assert/strict');
const realFetch = global.fetch;
const calls = [];
const host = 'https://moviesda38.com';
const filmPath = '/independent-film-2026-tamil-movie/';
const seriesPath = '/the-court-2026-tamil-web-series/';
const token = Buffer.from('server=example&exp=1893456000&path=The_Court_Season_01_Epi_68_1080p.mp4').toString('base64');
const leaf = `https://download.fastbytes.xyz/download.php?dl=${token}`;
function reply(body, url, init = {}) { const r = new Response(body, init); Object.defineProperty(r,'url',{value:url}); return r; }
global.fetch = async (input, init = {}) => {
  const url = String(input); calls.push(url);
  if (/github|mv_scrapper|mv_vault/i.test(url)) throw Error('A repo is not a Direct MP4 source');
  const u = new URL(url);
  if (url === host + seriesPath) return reply('<a href="/the-court-season-01-web-series/">Season 1</a>',url);
  if (url === host + '/the-court-season-01-web-series/') return reply('<a href="/the-court-2026-season-01-1080p-hd-web-series/">1080p</a>',url);
  if (u.hostname === 'moviesda38.com' && u.pathname === '/the-court-2026-season-01-1080p-hd-web-series/') {
    return reply(u.search ? '<a href="/download/the-court-season-01-epi-01-1080p-hd/">Episode 1</a>' : '<a href="/download/the-court-season-01-epi-68-1080p-hd/">Episode 68</a><a href="?page=2">2</a>',url);
  }
  if (u.hostname === 'moviesda38.com' && u.pathname.startsWith('/download/the-court-season-')) return reply('<a href="https://view.kollyview.xyz/open/file/42">Download</a>',url);
  if (url === 'https://view.kollyview.xyz/open/file/42') return reply('<a href="https://movies.downloadpage.xyz/download/page/42">server</a>',url);
  if (url === 'https://movies.downloadpage.xyz/download/page/42') return reply(`<a href="${leaf}">Download</a>`,url);
  if (url === host + '/unknown-title-2026-tamil-movie/') return reply('<a href="/some-film/">Film</a>',host+'/movies.php');
  if (url === host + filmPath) return reply('<a href="/film-original-movie/">Original</a>',url);
  if (url === host + '/film-original-movie/') return reply('<a href="/film-720p-hd/">720p</a>',url);
  if (url === host + '/film-720p-hd/') return reply('<a href="/download/film-720p/">Download</a>',url);
  if (url === host + '/download/film-720p/') return reply('<a href="https://view.kollyview.xyz/open/file/43">File</a>',url);
  if (url === 'https://view.kollyview.xyz/open/file/43') return reply('<a href="https://movies.downloadpage.xyz/download/page/43">Server</a>',url);
  if (url === 'https://movies.downloadpage.xyz/download/page/43') return reply('<a href="https://download.fastbytes.xyz/film">Server</a>',url);
  if (url === 'https://download.fastbytes.xyz/film') return reply(null,url,{status:302,headers:{location:'https://cdn.example.test/film.mp4'}});
  if (url === 'https://cdn.example.test/film.mp4') return reply(Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109,0,0,0,0]),url,{status:206,headers:{'content-type':'video/mp4'}});
  if (/^moviesda/.test(u.hostname)) return reply('',url,{status:404});
  throw Error(`Unexpected network request: ${url}`);
};
(async () => {
 const {matchMoviesda}=await import('../lib/moviesdaSource.js');
 const {resolveMoviesdaSeries}=await import('../lib/moviesda/series.js');
 const {resolveMoviesdaMovie}=await import('../lib/moviesda/resolve.js');
 const wrong=await matchMoviesda({title:'Unknown Title',year:2026});
 assert.equal(wrong,null,'a soft-404 redirect must not match an unrelated page');
 const m=await matchMoviesda({title:'Independent Film',year:2026});
 assert.equal(m.pageUrl,host+filmPath,'movie is found by live site search, without an index');
 const movie=await resolveMoviesdaMovie(m.pageUrl,{budgetMs:10000});
 assert.equal(movie.mp4s.length,1); assert.equal(movie.mp4s[0].health,'ok');
 const s=await matchMoviesda({title:'The Court',year:2026,allowSeries:true});
 assert.equal(s.pageUrl,host+seriesPath);
 const probe=async()=>({health:'ok'});
 const first=await resolveMoviesdaSeries(s.pageUrl,{season:1,episode:68,probe});
 assert.equal(first.foundEpisode,68);assert.equal(first.mp4s[0].url,leaf);
 const older=await resolveMoviesdaSeries(s.pageUrl,{season:1,episode:1,probe});
 assert.equal(older.foundEpisode,1,'a partial cached season must fetch older pages for the requested episode');
 assert.equal(older.exact,true);
 const before=calls.filter(x=>x===host+seriesPath).length;
 await resolveMoviesdaSeries(s.pageUrl,{season:1,episode:68,probe,fresh:true});
 assert.ok(calls.filter(x=>x===host+seriesPath).length>before,'Retry re-walks instead of reusing a signed link');
 assert.ok(!calls.some(x=>/github|mv_scrapper|mv_vault/i.test(x)));
 console.log('PASS independent Direct MP4: site-only matching, current file hop, movie, exact series episode, pagination and fresh retry');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{global.fetch=realFetch;});
