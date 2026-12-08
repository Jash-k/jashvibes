'use strict';
const assert = require('node:assert/strict');
const oldFetch = global.fetch;
let concurrent = 0, maxConcurrent = 0, walks = 0;
function response(body, url, init = {}) {
  const result = new Response(body, init);
  Object.defineProperty(result, 'url', { value: url });
  return result;
}
global.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url === 'https://old.example.test/movie/') {
    walks++;
    return response('<div class="f"><a href="/folder/">Folder</a></div>', 'https://new.example.test/movie/');
  }
  if (url === 'https://new.example.test/folder/') return response('<div class="f"><a href="/720p/">720p</a><a href="/1080p/">1080p</a></div>', url);
  const quality = url.includes('1080') ? '1080' : '720';
  if (/example\.test\/(720p|1080p)\/$/.test(url)) return response(`<a href="/download/${quality}">download</a>`, url);
  if (/example\.test\/download\/(720|1080)$/.test(url)) return response(`<a href="/download/file/${quality}">file</a>`, url);
  if (/example\.test\/download\/file\/(720|1080)$/.test(url)) return response(`<a href="/fastbytes/${quality}">server</a>`, url);
  if (url.includes('/fastbytes/')) {
    concurrent++; maxConcurrent = Math.max(maxConcurrent, concurrent);
    await new Promise(resolve => setTimeout(resolve, 60)); concurrent--;
    return response(null, url, { status: 302, headers: { location: `/media/${quality}.mp4` } });
  }
  if (url.includes('/media/')) return response(Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109,0,0,0,0]), url, { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-15/1000' } });
  throw new Error(`Unexpected URL ${url}`);
};
(async () => {
  const { resolveMoviesdaMovie } = await import('../lib/moviesda/resolve.js');
  const url = 'https://old.example.test/movie/';
  const first = await resolveMoviesdaMovie(url, { budgetMs: 10000 });
  assert.equal(first.mp4s.length, 2, 'relative links use the final redirect URL');
  assert.ok(first.mp4s.every(item => item.health === 'ok' && item.url.startsWith('https://new.example.test/media/')), 'relative server redirects become playable absolute URLs');
  assert.ok(maxConcurrent > 1, 'qualities resolve concurrently');
  await resolveMoviesdaMovie(url, { budgetMs: 10000 });
  assert.equal(walks, 1, 'ordinary requests reuse healthy cached links');
  await resolveMoviesdaMovie(url, { budgetMs: 10000, fresh: true });
  assert.equal(walks, 2, 'retry mints fresh links');
  console.log('PASS direct MP4: redirected bases, relative server redirects, concurrent qualities, cache and fresh retry');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { global.fetch = oldFetch; });
