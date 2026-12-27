/** Live isaiDub discovery and direct-file walking. No Vault or scraper index. */
import * as cheerio from 'cheerio';
import { slugify } from '../slug.js';

const ROOT = 'https://isaidubmovies.com';
const PLAYER = 'https://dub.onestream.today';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36';
const timeout = Number(process.env.MOVIESDA_TIMEOUT_MS || 12000);
const hits = new Map();
const TTL = 6 * 60 * 60 * 1000;

async function get(url) {
  let target = new URL(url);
  const origin = target.origin;
  if (![ROOT, PLAYER].includes(origin) || target.username || target.password) throw new Error('Unexpected upstream host');
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(target.href, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*' }, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(timeout) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      try { await response.body?.cancel(); } catch { /* no body */ }
      if (!location) throw new Error('Invalid upstream redirect');
      const next = new URL(location, target);
      if (next.origin !== origin || next.username || next.password) throw new Error('Unexpected upstream redirect');
      target = next;
      continue;
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    if (/just a moment|verify you are human|checking your browser|access denied/i.test(html.slice(0, 4000))) throw new Error('Source challenge');
    return { html, url: target.href };
  }
  throw new Error('Too many upstream redirects');
}
const normalized = (s = '') => String(s).toLowerCase().replace(/[’']/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
const titlePart = (s = '') => String(s).replace(/\s*\((?:19|20)\d{2}\)[\s\S]*$/, '').trim();
const yearOf = (s = '') => Number(String(s).match(/\(((?:19|20)\d{2})\)/)?.[1] || 0);
const seasonOf = (s = '') => Number(String(s).match(/season[\s_(-]*0*(\d+)/i)?.[1] || 0);
const episodeOf = (s = '') => Number(String(s).match(/(?:episode|epi|ep)[\s_(-]*0*(\d+)/i)?.[1] || 0);
const qualityOf = (s = '') => String(s).match(/(?:^|[^a-z0-9])(1080p|720p|480p|360p)(?![a-z0-9])/i)?.[1]?.toLowerCase() || '';
const rank = q => ({ '1080p': 0, '720p': 1, '480p': 2, '360p': 3 }[q] ?? 4);

function anchors(html, base) {
  const $ = cheerio.load(html), rows = [];
  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href'), base);
      if (u.origin !== ROOT || u.username || u.password) return;
      u.hash = '';
      rows.push({ url: u.href, path: u.pathname, label: $(el).text().replace(/\s+/g, ' ').trim() });
    } catch { /* malformed link */ }
  });
  return rows;
}

/**
 * Some shows are listed by a season subtitle instead of the TMDB series title.
 * Keep aliases scoped to verified identities, type and season: a broad "Harry
 * Potter" prefix match could silently select a film or another adaptation.
 */
export async function searchDubbed(title, year = 0, type = 'movie', { fresh = false, tmdbId = 0, imdbId = '', season = 1 } = {}) {
  const tmdb = Number(tmdbId) || 0;
  const imdb = String(imdbId || '').toLowerCase();
  const matchingIdentity = (!tmdb || tmdb === 224377) && (!imdb || imdb === 'tt13918446')
    && (tmdb === 224377 || imdb === 'tt13918446' || (!tmdb && !imdb && Number(year) === 2026));
  if (type === 'series' && Number(season) === 1 && normalized(title) === 'harry potter' && matchingIdentity) {
    const seasonTitle = await searchDubbedExact('Harry Potter and the Philosophers Stone', 2026, type, { fresh });
    if (seasonTitle) return seasonTitle;
  }
  return searchDubbedExact(title, year, type, { fresh });
}

/** Exact title and compatible year only: ambiguous names never select another work. */
async function searchDubbedExact(title, year = 0, type = 'movie', { fresh = false } = {}) {
  const name = normalized(title), wantedYear = Number(year) || 0;
  if (!name || !['movie', 'series'].includes(type)) return null;
  const key = `${type}|${name}|${wantedYear}`;
  const cached = hits.get(key);
  if (!fresh && cached && Date.now() - cached.at < TTL) return cached.url;
  const suffix = type === 'series' ? 'tamil-dubbed-web-series' : 'tamil-dubbed-movie';
  const variants = [...new Set([slugify(String(title).replace(/[’']/g, '')), slugify(title)].filter(Boolean))];
  if (wantedYear) for (const slug of variants) {
    const path = `/movie/${slug}-${wantedYear}-${suffix}/`;
    try {
      const page = await get(ROOT + path);
      const $ = cheerio.load(page.html), heading = $('.line').first().text().trim();
      if (new URL(page.url).pathname === path && normalized(titlePart(heading)) === name && (!yearOf(heading) || yearOf(heading) === wantedYear)) {
        hits.set(key, { url: page.url, at: Date.now() }); return page.url;
      }
    } catch { /* try listing */ }
  }
  const listing = type === 'series' ? '/tamil-dubbed-web-series/' : '/tamil-dubbed-hollywood-movies/';
  const found = new Set(), seen = new Set();
  let url = ROOT + listing;
  for (let n = 0; url && n < 4; n++) {
    if (seen.has(url)) break;
    seen.add(url);
    let page;
    try { page = await get(url); } catch { break; }
    const rows = anchors(page.html, page.url);
    for (const row of rows) {
      if (!new RegExp(`^/movie/[^/]+-${suffix}/$`, 'i').test(row.path)) continue;
      if (normalized(titlePart(row.label)) !== name) continue;
      const listedYear = yearOf(row.label);
      if (wantedYear && listedYear && listedYear !== wantedYear) continue;
      found.add(row.url);
    }
    const next = rows.map(row => { try { return new URL(row.url); } catch { return null; } })
      .filter(u => u && u.pathname === listing && Number(u.searchParams.get('get-page') || u.searchParams.get('page')) > n + 1)
      .sort((a,b) => Number(a.searchParams.get('get-page') || a.searchParams.get('page')) - Number(b.searchParams.get('get-page') || b.searchParams.get('page')))[0];
    url = next?.href || '';
  }
  if (found.size !== 1) return null;
  const result = [...found][0];
  hits.set(key, { url: result, at: Date.now() });
  return result;
}

/** Walk only the requested season/episode; limit upstream pages and never return an iframe. */
export async function resolveDubbed(itemUrl, { type = 'movie', season = 1, episode = 1, probe = null, budgetMs = 25000 } = {}) {
  const root = new URL(itemUrl);
  if (root.origin !== ROOT || !/^\/movie\/[^/]+\/$/.test(root.pathname)) throw new Error('Invalid isaiDub item');
  const deadline = Date.now() + budgetMs, queue = [{ url: root.href, depth: 0, quality: '', ep: 0 }], seen = new Set(), ids = new Map();
  while (queue.length && seen.size < 18 && Date.now() < deadline) {
    const task = queue.shift();
    if (seen.has(task.url)) continue;
    seen.add(task.url);
    let page;
    try { page = await get(task.url); } catch { continue; }
    const rows = anchors(page.html, page.url);
    for (const row of rows) {
      const text = `${row.label} ${row.path}`, n = episodeOf(text) || task.ep, sn = seasonOf(text), q = qualityOf(text) || task.quality;
      if (type === 'series' && ((sn && sn !== Number(season)) || (n && n !== Number(episode)))) continue;
      const file = row.path.match(/^\/download\/page\/(\d+)\/?$/);
      if (file) {
        if (type === 'series' && n !== Number(episode)) continue;
        if (!ids.has(file[1])) ids.set(file[1], { quality: q || 'HD', episode: n });
        continue;
      }
      if (task.depth >= 4) continue;
      // Only source-owned title/stage/quality/episode folders and their pagination.
      const folder = /^\/movie\/[^/]+\/$/.test(row.path) && /original|predvd|hdrip|season|episode|\bepi\b|\d+p|\/movie\/\d+\//i.test(text);
      const pagination = row.path === new URL(task.url).pathname && /^(?:\d+)$/.test(new URL(row.url).searchParams.get('get-page') || new URL(row.url).searchParams.get('page') || '');
      if (folder || pagination) queue.push({ url: row.url, depth: task.depth + (pagination ? 0 : 1), quality: q, ep: n });
    }
    queue.sort((a,b) => rank(a.quality) - rank(b.quality));
  }
  const candidates = [];
  for (const [id, info] of [...ids].sort((a,b) => rank(a[1].quality) - rank(b[1].quality)).slice(0, 4)) {
    if (Date.now() >= deadline) break;
    try {
      const page = await get(`${PLAYER}/stream/video/${id}`), $ = cheerio.load(page.html);
      const raw = $('video source[src], video[src]').first().attr('src');
      if (!raw) continue;
      const u = new URL(raw, page.url);
      if (u.protocol !== 'https:' || u.username || u.password || !/^(?:download\.isaidub\.dad|(?:[a-z0-9-]+\.)?dubshare\.one)$/i.test(u.hostname)) continue;
      const health = typeof probe === 'function' ? await probe(u.href) : {};
      candidates.push({ url: u.href, quality: info.quality, label: `Direct MP4 · isaiDub · ${info.quality}`, health: health?.health || 'unknown', sizeBytes: Number(health?.sizeBytes) || 0, ...(type === 'series' ? { episode: Number(episode), exact: true } : {}) });
    } catch { /* next file */ }
  }
  return { mp4s: candidates, reason: candidates.length ? '' : type === 'series' ? `No direct file found for season ${season}, episode ${episode} on isaiDub.` : 'No direct file found on isaiDub.' };
}
