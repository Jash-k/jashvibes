'use strict';
const assert = require('node:assert/strict');
const actualFetch = global.fetch;
const hits = [];
function result(content, url, status=200) { const res = new Response(content, {status}); Object.defineProperty(res, 'url', {value:url}); return res; }
global.fetch = async (request) => {
 const u=String(request); hits.push(u);
 if(u.includes('raw.githubusercontent.com')) return result('[]',u);
 if(u.includes('/om-operation-mole-2026-tamil-movie/')) return result('<div class="f"><a href="/om-operation-mole-hd-movie/">OM HD</a></div>',u);
 if(u.includes('/chaalchitra-the-sacred-frame-2026-tamil-web-series/')) return result('<a href="/chaalchitra-the-sacred-frame-season-01-web-series/">Season 1</a>',u);
 if(u.includes('/tamil-web-series-download/')) return result('<a href="/chaalchitro-unrelated-2026-tamil-web-series/">Chaalchitro Unrelated (2026)</a>',u);
 return result('not found',u,404);
};
(async()=>{
 const {searchMoviesdaMovie} = await import('../lib/moviesda/resolve.js');
 const {searchMoviesdaSeries} = await import('../lib/moviesda/series.js');
 const {matchMoviesda} = await import('../lib/moviesdaSource.js');
 assert.match(await searchMoviesdaMovie('O.M: Operation Mole',2026), /om-operation-mole-2026-tamil-movie/);
 assert.equal(await searchMoviesdaSeries('Chaalchitro The Ekchala Murders',2026),null,'shared single word must not match unrelated series');
 const item = await matchMoviesda({title:'Chaalchitro: The Ekchala Murders',year:2026,tmdbId:328925,allowSeries:true});
 assert.match(item.pageUrl,/chaalchitra-the-sacred-frame/);
 const unknown = await matchMoviesda({title:'Chaalchitro: The Ekchala Murders',year:2026,tmdbId:999999,allowSeries:true});
 assert.equal(unknown,null,'identity-scoped alias cannot leak to another TV id');
 console.log('PASS Direct MP4: dotted initials, strong series match and identity-scoped alternate title');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{global.fetch=actualFetch});
