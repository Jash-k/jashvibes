/**
 * Moviesda — web-series resolver.
 *
 * The movie walker in `resolve.js` walks one shape:
 *
 *   item → quality folders → resolution pages → /download/<id> → server → 302 MP4
 *
 * A web series has no quality folders. It has a different shape entirely:
 *
 *   item (-tamil-web-series) → season page (paginated, ~30 eps/page)
 *        → /download/<episode-slug>/ → download/file/<id>
 *        → download/page/<id> → play.onestream.today/stream/page/<id>
 *        → inline `download.php?dl=<base64>` → 302 → signed R2 MP4
 *
 * The movie walker drops the series item page at stage 1 (its only folder is
 * unlabelled, and quality-less folders are filtered out), which is why Direct
 * MP4 answered "not in the catalogue" for every series. This module walks the
 * series shape, and is written to be exercised without a network: every URL it
 * classifies is a pure function, and the parser takes HTML rather than fetching
 * it.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};
const TIMEOUT_MS = Number(process.env.MOVIESDA_TIMEOUT_MS || 12000);
const PAGE_LIMIT = Number(process.env.MOVIESDA_SEASON_PAGES || 12);

const absolute = (base, href) => {
  try { return new URL(href, base).toString(); } catch { return ''; }
};
const clean = (value = '') => String(value).replace(/\s+/g, ' ').trim();

/**
 * Which mirror to fetch from.
 *
 * The site 301s its old numeric domains to a new one, so a hardcoded host is a
 * time bomb: `moviesda34.com` now answers 301 → `moviesda36.com`, and a walker
 * that keeps the old host keeps following redirects (or stops working the day
 * the redirect is dropped). Mirrors are tried in order and the first that
 * answers wins; `BASES` comes from the caller so the list stays in one place.
 */
export const SERIES_ROOT = ['https://moviesda38.com', 'https://moviesda37.com', 'https://moviesda36.com', 'https://moviesda34.com', 'https://movies.downloadpage.xyz'];

async function get(url, { referer } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: referer ? { ...HEADERS, Referer: referer } : HEADERS,
      redirect: 'follow',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) {
      // A 404 is the site telling us the page is not there — a fact about the title.
      // Anything else (a 5xx, a 403 from a mirror, an empty 200) is a fact about the
      // request. Only the former may be remembered as "this does not exist".
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      error.notFound = response.status === 404;
      throw error;
    }
    return { html: await response.text(), url: response.url || url };
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch a path from the first mirror that answers, returning its final URL as base. */
async function getFromAny(hosts, path, options) {
  let lastError = new Error('no mirror answered');
  let missing = 0;
  for (const host of hosts) {
    try {
      const out = await get(new URL(path, host).toString(), options);
      return { ...out, origin: new URL(out.url).origin };
    } catch (error) {
      lastError = error;
      /* "The site says this page does not exist" and "the site did not answer" are
       * different facts. Only the first one is evidence about a title; the second is
       * evidence about the network, and caching it as absence is how a title goes
       * missing for hours after one dropped request. */
      if (error?.notFound) missing += 1;
    }
  }
  /* Zero answers is not agreement. When every mirror failed for a reason that is not
   * 404, the only thing learned is that the site could not be reached, so the error
   * must not carry `notFound` — a caller treats that flag as "this title does not
   * exist" and caches it. This is the mirror-hop version of the same trap the search
   * itself had: `missing === hosts.length` was true for an all-network-failure too,
   * because it counted a partial tally rather than a confident one. */
  const confirmedMissing = hosts.length > 0 && missing === hosts.length;
  throw Object.assign(lastError, { notFound: confirmedMissing, unreachable: !confirmedMissing });
}

/* ── URL classification (pure) ─────────────────────────────────────────── */

/** A web-series item page: `/some-title-2025-tamil-web-series/`. */
export const isSeriesUrl = (url = '') => /-web-series\/?(\?|#|$)/i.test(String(url));

/** A season of a series: `/bigg-boss-season-10-web-series/`. */
export const isSeasonUrl = (url = '') => /-season-\d{1,2}-web-series\/?(\?|#|$)/i.test(String(url));

/** An episode's download page: `/download/bigg-boss-...-epi-81-.../`. */
export const isEpisodeUrl = (url = '') => /\/download\/[^/?#]+/i.test(String(url));

/** The season number a URL states, or 0. Reads `season-10`, `s10`, `season 10`. */
export function seasonOf(url = '') {
  const text = String(url);
  const match = /\bsea(?:son)?[-_ .]?(\d{1,2})\b/i.exec(text) || /\bs(\d{1,2})\b/i.exec(text);
  return match ? Number(match[1]) : 0;
}

/**
 * The episode number a URL states, or 0.
 *
 * Series pages write this several ways in practice — `epi-81`, `episode-81`,
 * `e81`, `ep-81` — and Bigg Boss numbers by day (`epi-81-day-80`), so the
 * *episode* token has to win over any other number in the slug. Anything that
 * is not one of those forms returns 0 and is treated as "unlabelled", which the
 * matcher refuses to guess at.
 */
export function episodeOf(url = '') {
  const text = String(url);
  const patterns = [
    /\bepi(?:sode)?[-_ ]?(\d{1,4})\b/i,
    /\bep[-_ ]?(\d{1,4})\b/i,
    /\be(\d{1,4})\b/i,
    /\bs\d{1,2}e(\d{1,4})\b/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return Number(match[1]);
  }
  return 0;
}

/**
 * Group episode links by the season they belong to, newest first.
 *
 * A season page lists episodes in reverse order and its pagination is
 * `?page=N`. Two things matter to the caller: the links in page order (so the
 * closest-number fallback can tell "one away" from "forty away"), and the
 * season each link states. A link that names neither a season nor an episode is
 * kept out — it is navigation, not an episode.
 */
export function parseEpisodeLinks(html = '', base = '') {
  const out = [];
  const seen = new Set();
  const pattern = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,160}?)<\/a>/gi;
  let match;
  while ((match = pattern.exec(String(html)))) {
    const href = match[1];
    if (!isEpisodeUrl(href)) continue;
    const url = absolute(base, href);
    if (!url || seen.has(url)) continue;
    const episode = episodeOf(url);
    if (!episode) continue;
    seen.add(url);
    out.push({ url, episode, season: seasonOf(url), label: clean(match[2].replace(/<[^>]+>/g, '')) });
  }
  return out;
}

/**
 * The quality sub-folders a season page offers when it does not list episodes itself.
 *
 * Bigg Boss puts its episodes straight on the season page. Court does not:
 *
 *   /the-court-2026-tamil-web-series/          item — "The Court (Season 01)" folder
 *   /the-court-season-01-web-series/           season — 720p and 1080p folders, no episodes
 *   /the-court-2026-season-01-720p-hd-web-series/  quality — epi-37 … epi-56 here
 *
 * The walker only knew the first shape, so on Court it read the season page, found no
 * `/download/` links, and answered "The series page listed no episode links (layout may
 * have changed)" — a layout warning for a site that was behaving perfectly normally.
 */
export function parseQualityFolders(html = '', base = '') {
  const out = [];
  const seen = new Set();
  const pattern = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,160}?)<\/a>/gi;
  let match;
  while ((match = pattern.exec(String(html)))) {
    const href = match[1];
    const url = absolute(base, href);
    /* A folder, not an episode and not a page of the same list. It must look like a
     * series page (so `/tamil-movies/a/` and the A–Z furniture are ignored) and carry
     * either a quality word in the href or a quality word in its label. */
    if (!url || !isSeriesUrl(url) || isEpisodeUrl(href) || /\?(?:[^"#]*&)?page=\d+/i.test(href)) continue;
    const label = clean(match[2].replace(/<[^>]+>/g, ''));
    const hint = `${url} ${label}`;
    if (!/\b(1080p|720p|480p|360p|hd)\b/i.test(hint)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ url, label, quality: (/\b(1080p|720p|480p|360p)\b/i.exec(hint) || [])[1]?.toLowerCase() || 'hd' });
  }
  /* Highest quality first: the panel's own ordering puts 1080p above 720p, and this is
   * the order the walker will try when the wanted episode is not on the first folder. */
  const rank = { '1080p': 0, '720p': 1, '480p': 2, '360p': 3, 'hd': 4 };
  return out.sort((a, b) => (rank[a.quality] ?? 9) - (rank[b.quality] ?? 9));
}

/** The `?page=N` links a season page carries, as absolute URLs. */
export function parseSeasonPages(html = '', base = '') {
  const out = [];
  const seen = new Set();
  const pattern = /href="([^"]*\?(?:[^"]*&)?page=\d+[^"]*)"/gi;
  let match;
  while ((match = pattern.exec(String(html)))) {
    const url = absolute(base, match[1]);
    if (url && !seen.has(url)) { seen.add(url); out.push(url); }
  }
  return out;
}

/**
 * Choose the episode for the S/E the viewer is watching.
 *
 * The owner's rule: an exact match wins; failing that, the nearest episode
 * number, and the result says so (`exact: false`) so the panel can label it
 * "closest episode on this source" instead of pretending it is the right one.
 * A series whose links carry no episode number is `null` — never a guess.
 *
 * `season` mismatch is not a candidate at all: episode 5 of season 1 is not
 * episode 5 of season 3, and playing it would be the wrong thing to watch.
 */
export function pickEpisode(links = [], { season = 0, episode = 0 } = {}) {
  const wanted = Number(episode) || 0;
  if (!wanted || !links.length) return null;
  /* A link whose number could not be read (`episodeOf` returned 0) is not episode
   * zero — it is an unnumbered link. Offering it would mean playing a page we could
   * not identify while the UI claimed a substitution distance; the honest reading of
   * "no number" is "not this episode". */
  const numbered = links.filter((link) => Number(link.episode) > 0);
  if (!numbered.length) return null;
  const inSeason = season ? numbered.filter((link) => !link.season || link.season === Number(season)) : numbered;
  if (!inSeason.length) return null;

  const exact = inSeason.find((link) => link.episode === wanted);
  if (exact) return { ...exact, exact: true, distance: 0 };

  // Nearest by episode number. Ties go to the lower number: "the previous one"
  // is a less surprising substitution than "the one after the end".
  let best = null;
  for (const link of inSeason) {
    const distance = Math.abs(link.episode - wanted);
    if (!best || distance < best.distance || (distance === best.distance && link.episode < best.episode)) {
      best = { ...link, distance };
    }
  }
  return best ? { ...best, exact: false } : null;
}

/* ── the leaf: a signed MP4 behind a page ──────────────────────────────── */

/**
 * The direct-download URL an onestream play page holds.
 *
 * The play page embeds `<script src="https://download.fastbytes.xyz/download.php?dl=<base64>">`.
 * The payload decodes to `server=…&hash=…&exp=…&path=<filename>.mp4&stream=0`:
 * the filename is the only quality information the series pages publish, and
 * `exp` is the token's expiry, which is worth reporting because a link minted
 * from a stale page is already dead when it is clicked.
 */
export function parsePlayPage(html = '') {
  const text = String(html);
  const src = /https?:\/\/[^\s"'<>]*(?:download|open)\.php\?dl=([A-Za-z0-9%+/=]+)/i.exec(text);
  if (!src) return null;
  const url = src[0];
  let payload = '';
  try { payload = Buffer.from(decodeURIComponent(src[1]), 'base64').toString('utf8'); } catch { payload = ''; }
  const param = (name) => new RegExp(`(?:^|&)${name}=([^&]*)`).exec(payload)?.[1] || '';
  const path = param('path');
  const exp = Number(param('exp')) || 0;
  return {
    url,
    file: decodeURIComponent(path || '').replace(/_/g, ' ') || '',
    exp,
    // `exp` is a Unix timestamp; 0 means the page did not state one.
    expires: exp ? new Date(exp * 1000).toISOString() : '',
  };
}

// Not `\b…p\b`: filenames separate with underscores and dots, and `_` is a word
// character, so a word boundary after the `p` misses `X_1080p_HD.mp4`. Any
// non-alphanumeric edge counts as an edge.
const QUALITY_RE = /(?:^|[^a-z0-9])(2160|1440|1080|720|576|540|480|360|240)p(?![a-z0-9])/i;

/**
 * Read a resolution out of a filename, and nothing else.
 *
 * Series files are named like `Moviesda.Mobi_-_Bigg_Boss_2026_Season_10__Epi_81_
 * _Day_80_25-11-2026_.mp4` — often with no resolution at all. An unstamped name
 * is `''` (the panel shows "HD"), never a guess at a number the source did not
 * publish. A resolution printed in the *page* around it is used as a fallback,
 * because the season page does advertise "720p / 1080p".
 */
export function qualityFromName(file = '', pageText = '') {
  const fromFile = QUALITY_RE.exec(String(file));
  if (fromFile) return `${fromFile[1]}p`;
  const fromPage = QUALITY_RE.exec(String(pageText));
  return fromPage ? `${fromPage[1]}p` : '';
}

/** Bytes as a short label: 1153224080 → "1.1 GB". 0 stays empty. */
export function sizeLabel(bytes = 0) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let size = value;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; }
  // One decimal while it informs, none once it cannot: "1.1 GB", "900 MB", "2 KB" —
  // never "2.0 KB", which reads as a measurement precise to 100 bytes.
  const rounded = size >= 10 || index === 0 ? String(Math.round(size)) : size.toFixed(1).replace(/\.0$/, '');
  return `${rounded} ${units[index]}`;
}

/* ── the walk ──────────────────────────────────────────────────────────── */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Follow one episode page to a signed MP4.
 *
 * Episode page → `download/file/<id>` (the app's own intermediate hosts) →
 * `download/page/<id>` → the play page → the signed downloader. Each hop is
 * one fetch, and the hosts in between are read from the page rather than
 * assumed, because the intermediate host has moved before
 * (`download.moviespage.xyz` today, `movies.downloadpage.xyz` last month).
 */
async function resolveEpisodeLink(episodeUrl, { hosts = SERIES_ROOT, onStep } = {}) {
  const step = (name, detail) => { try { onStep?.(name, detail); } catch { /* logging must never break a walk */ } };
  const { html, origin } = await getFromAny(hosts, new URL(episodeUrl).pathname, { referer: hosts[0] });
  step('episode', episodeUrl);

  const fileHref = /href="(https:\/\/view\.kollyview\.xyz\/open\/file\/\d+\/?(?:\?[^"]*)?)"/i.exec(html)?.[1]
    || /href="([^"]*\/download\/file\/[^"]+)"/i.exec(html)?.[1];
  if (!fileHref) return null;
  const fileUrl = absolute(origin, fileHref);

  // The file page is a stub: it names the page that carries the servers.
  const fileOut = await get(fileUrl, { referer: episodeUrl });
  step('file', fileUrl);
  const pageHref = /href="([^"]*\/download\/page\/[^"]+)"/i.exec(fileOut.html)?.[1];
  if (!pageHref) return null;
  const pageUrl = absolute(new URL(fileOut.url).origin, pageHref);

  const pageOut = await get(pageUrl, { referer: fileUrl });
  step('page', pageUrl);
  // The current download page itself advertises the direct downloader.
  // Prefer it; older pages can still fall back to their player page below.
  const direct = parsePlayPage(pageOut.html);
  if (direct) return { ...direct, pageUrl, fileUrl };
  // The play page is the only link that carries a file; the rest are ads and
  // shares. Prefer it explicitly rather than taking "the first link".
  const playHref = /href="([^"]*(?:onestream|play)[^"]*)"/i.exec(pageOut.html)?.[1]
    || /<a\b[^>]*href="([^"]+)"/i.exec(pageOut.html)?.[1];
  if (!playHref) return null;
  const playUrl = absolute(new URL(pageOut.url).origin, playHref);

  const playOut = await get(playUrl, { referer: pageUrl });
  step('play', playUrl);
  const leaf = parsePlayPage(playOut.html);
  if (!leaf) return null;
  step('leaf', leaf.url);
  return { ...leaf, playUrl, pageUrl, fileUrl };
}

const seriesCache = new Map(); // `${season}|${episode}|${itemUrl}` -> { at, result }
const seasonCache = new Map(); // seasonUrl -> { at, links }
const SERIES_TTL_MS = Number(process.env.MOVIESDA_SERIES_TTL_MS || 30 * 60 * 1000);
const SEASON_TTL_MS = Number(process.env.MOVIESDA_SEASON_TTL_MS || 20 * 60 * 1000);

/**
 * Resolve one episode of one series to fresh MP4 candidates.
 *
 * Returns the same envelope as the movie walker — `{ mp4s, health, reason }` —
 * so the route and the panel handle a series exactly like a film:
 *
 *   mp4s: [{ quality, url, size, sizeBytes, label, episode, exact }]
 *
 * Only the episode being watched is resolved (the owner's choice): a season is
 * paginated and hundreds of episodes deep, and crawling it to answer "play
 * episode 5" would cost the source far more than it gives back.
 */
export async function resolveMoviesdaSeries(itemUrl, { season = 1, episode = 1, hosts = SERIES_ROOT, budgetMs = 24000, probe = null, fresh = false } = {}) {
  const key = `${season}|${episode}|${itemUrl}`;
  const cached = seriesCache.get(key);
  if (cached && !fresh && Date.now() - cached.at < SERIES_TTL_MS) return { ...cached.result, cached: true };

  const deadline = Date.now() + budgetMs;
  const out = { mp4s: [], reason: '', season, episode, itemUrl, steps: [] };
  const onStep = (name, detail) => out.steps.push({ name, detail });

  try {
    // ── 1. season page ────────────────────────────────────────────────
    const itemOut = await get(itemUrl, { referer: hosts[0] });
    onStep('item', itemUrl);
    // The item page lists "Bigg Boss (Season 10)" and other seasons as folders;
    // a series with one season links straight to it.
    const seasonLinks = [...String(itemOut.html).matchAll(/<a\b[^>]*href="([^"]*-season-\d+-[^"]*)"[^>]*>([\s\S]{0,120}?)<\/a>/gi)]
      .map((match) => ({ url: absolute(itemOut.url, match[1]), label: clean(match[2].replace(/<[^>]+>/g, '')) }));
    const wanted = seasonLinks.find((link) => seasonOf(link.url) === Number(season)) || seasonLinks[0] || null;

    let seasonUrl = wanted?.url || (isSeasonUrl(itemUrl) ? itemUrl : '');
    if (!seasonUrl) {
      // A single-season series puts its episodes on the item page itself.
      seasonUrl = itemUrl;
    }
    if (seasonOf(seasonUrl) && Number(seasonOf(seasonUrl)) !== Number(season)) {
      out.reason = `This series has no season ${season} on the source.`;
      return out;
    }

    // ── 2. the episode list (cached per season, paginated when needed) ──
    let links = [];
    /* Keyed by the season's URL, not by its number: `3` is season 3 of *some* series, so
     * two shows both on season 1 shared one entry and the second one read the first one's
     * episode list. Only a same-series revisit could ever be right by accident. */
    const seasonKey = seasonUrl;
    const known = seasonCache.get(seasonKey);
    if (known && !fresh && Date.now() - known.at < SEASON_TTL_MS && known.links.some(link => link.episode === Number(episode))) {
      links = known.links;
    } else {
      const first = seasonUrl === itemUrl ? itemOut : await get(seasonUrl, { referer: itemUrl });
      onStep('season', seasonUrl);
      links = parseEpisodeLinks(first.html, first.url);

      /* A season page either lists its episodes or holds quality folders that do. When it
       * lists none, the old code paginated a page with nothing to page through and then
       * blamed the layout. Follow the folders instead — highest quality first — and only
       * spend a page fetch on a page that actually has episodes. */
      if (!links.length) {
        const folders = parseQualityFolders(first.html, first.url);
        for (const folder of folders) {
          if (links.some((link) => link.episode === Number(episode))) break;
          if (Date.now() > deadline) break;
          onStep('quality-folder', `${folder.label || folder.quality} — ${folder.url}`);
          let qualityPage;
          try { qualityPage = await get(folder.url, { referer: seasonUrl }); } catch { continue; }
          for (const link of parseEpisodeLinks(qualityPage.html, qualityPage.url)) {
            if (!links.some((knownLink) => knownLink.url === link.url)) links.push(link);
          }
          // Some folders paginate too; the same rule applies — only while the episode is missing.
          for (const pageUrl of parseSeasonPages(qualityPage.html, qualityPage.url).slice(0, PAGE_LIMIT)) {
            if (links.some((link) => link.episode === Number(episode))) break;
            if (Date.now() > deadline) break;
            await sleep(120);
            try {
              const page = await get(pageUrl, { referer: folder.url });
              for (const link of parseEpisodeLinks(page.html, page.url)) {
                if (!links.some((knownLink) => knownLink.url === link.url)) links.push(link);
              }
            } catch { /* a missing page is not a missing series */ }
          }
        }
      }

      const pages = links.length ? parseSeasonPages(first.html, first.url) : [];
      // Page 1 already lists the newest ~30 episodes. Older episodes need the
      // further pages, which are only fetched while the wanted episode is still
      // missing and the budget allows — never the whole series.
      for (const pageUrl of pages.slice(0, PAGE_LIMIT)) {
        if (links.some((link) => link.episode === Number(episode))) break;
        if (Date.now() > deadline) break;
        await sleep(120);
        try {
          const page = await get(pageUrl, { referer: seasonUrl });
          for (const link of parseEpisodeLinks(page.html, page.url)) {
            if (!links.some((knownLink) => knownLink.url === link.url)) links.push(link);
          }
        } catch { /* a missing page is not a missing series */ }
      }
      // A container (quality folders) has no episode list of its own; caching it under
      // the season URL would make the next visit skip the folders it descended into.
      if (links.length) seasonCache.set(seasonKey, { at: Date.now(), links });
    }

    if (!links.length) {
      out.reason = 'This series has no episode links on the source yet — the season page and its quality folders were both checked.';
      return out;
    }

    // ── 3. the episode being watched ────────────────────────────────
    const chosen = pickEpisode(links, { season, episode });
    if (!chosen) {
      out.reason = `No episode ${episode} link on this source yet.`;
      out.available = links.slice(0, 3).map((link) => link.episode);
      return out;
    }

    // ── 4. the leaf, then health ────────────────────────────────────
    const leaf = await resolveEpisodeLink(chosen.url, { hosts, onStep });
    if (!leaf) {
      out.reason = 'The episode page had no playable file behind it.';
      return out;
    }

    const pageText = String(itemOut.html);
    const quality = qualityFromName(leaf.file, pageText);
    const candidate = {
      quality: quality || 'HD',
      url: leaf.url,
      file: leaf.file,
      expires: leaf.expires,
      label: `Direct MP4 · moviesda · ${quality || 'HD'}`,
      episode: chosen.episode,
      exact: chosen.exact,
      distance: chosen.distance,
    };
    if (typeof probe === 'function') {
      const health = await probe(leaf.url);
      candidate.health = health?.health || 'unknown';
      candidate.healthStatus = health?.status || 0;
      candidate.sizeBytes = Number(health?.sizeBytes) || 0;
    }
    candidate.size = sizeLabel(candidate.sizeBytes);
    out.mp4s.push(candidate);
    out.exact = chosen.exact;
    out.wantedEpisode = Number(episode);
    out.foundEpisode = chosen.episode;
    if (!chosen.exact) out.note = `This source is missing episode ${episode}; showing episode ${chosen.episode} instead.`;
    out.health = {
      checked: 1,
      ok: candidate.health === 'ok' ? 1 : 0,
      dead: candidate.health === 'dead' ? 1 : 0,
    };
    if (candidate.health === 'dead') out.reason = 'The file host refused this episode right now — retry in a moment.';
  } catch (error) {
    out.reason = error?.name === 'AbortError' ? 'moviesda did not answer in time — try once more' : (error?.message || 'The series page could not be read.');
  }

  // Found links are worth remembering; a failed walk is not (the token in the
  // leaf URL is per-request, so a "dead" verdict from one minute is not a fact).
  if (out.mp4s.length) seriesCache.set(key, { at: Date.now(), result: out });
  return out;
}

/**
 * Find a series' item page by title.
 *
 * Two moves, in this order, and the second is why this works at all:
 *
 * 1. **Guess the slug.** Free when it hits (`Gullak` → `/gullak-2026-tamil-web-series/`).
 *    The trailing slash is not cosmetic — without it the site redirects to
 *    `movies.php` and the guess "succeeds" on the wrong page.
 *
 * 2. **Read the listing.** Guessing fails on any title whose slug the site spells
 *    differently from TMDB ("Bigg Boss Season 10" is filed as `bigg-boss-2026`), and
 *    that is most of them. The listing at `/tamil-web-series-download/` is paginated
 *    and states each item's title as link text, so it can be matched on the words
 *    rather than on a guess. Only pages up to the budget are read; the first page
 *    is read first and satisfies nearly every query.
 *
 * A page only counts once it parses into something walkable — at least one season
 * link or one episode link. "The URL looks right" is not evidence that it is.
 */
const SERIES_LISTING = '/tamil-web-series-download/';
const SERIES_LIST_PAGES = Number(process.env.MOVIESDA_SERIES_LIST_PAGES || 4);

/** Words that carry no identity, so matching on them would match everything. */
const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'tamil', 'web', 'series', 'download', 'season', 'part', 'full', 'hd', 'movie']);

const words = (value) => String(value || '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .split(' ')
  .filter((word) => word && !STOP_WORDS.has(word));

/** Item links a listing page carries, as `{ url, title, year }`. */
export function parseSeriesListing(html = '', base = '', hosts = SERIES_ROOT) {
  const origin = hosts[0] || base;
  const found = [];
  const seen = new Set();
  const anchor = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchor.exec(html))) {
    const href = match[1];
    if (!/-tamil-web-series\/?$/i.test(href)) continue;
    let url;
    try { url = new URL(href, base || origin).toString(); } catch { continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    const title = match[2].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    const year = Number((/\((\d{4})\)/.exec(title) || [])[1]) || 0;
    found.push({ url, title, year });
  }
  return found;
}

/** How well a listing entry answers a query: shared words, year agreement. */
function listingScore(entry, wanted = [], year = 0) {
  const have = new Set(words(entry.title));
  const shared = wanted.filter((word) => have.has(word)).length;
  // Reject weak one-word matches and conflicting known years. The former
  // silently selected unrelated series sharing a title word.
  if (shared !== wanted.length || (year && entry.year && entry.year !== year)) return 0;
  const completeness = shared / wanted.length;
  const yearBonus = year && entry.year === year ? 0.5 : 0;
  return completeness + yearBonus;
}

export async function searchMoviesdaSeries(title, year, { hosts = SERIES_ROOT } = {}) {
  const slug = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) return null;
  /* Every fetch failing for a reason that is not "404" means the search did not
   * happen. It must not be reported as `null` — `null` says "this series is not on
   * the site", and callers cache that. See `unreachable` below. */
  let answered = false;

  /* 1. The slug guess. */
  const guesses = year
    ? [`/${slug}-${year}-tamil-web-series/`, `/${slug}-tamil-web-series/`]
    : [`/${slug}-tamil-web-series/`];
  for (const path of [...new Set(guesses)]) {
    try {
      const out = await getFromAny(hosts, path);
      answered = true; // a real reply, whatever it contains
      if (!isSeriesUrl(out.url)) continue;
      const seasons = [...String(out.html).matchAll(/href="[^"]*-season-\d+-[^"]*"/gi)].length;
      if (seasons || parseEpisodeLinks(out.html, out.url).length) return out.url;
    } catch (error) {
      if (error?.notFound) answered = true; // the site answered: this guess is wrong
    }
  }

  /* 2. The listing, read page by page until the budget or the pages run out. */
  const wanted = words(title);
  const wantYear = Number(year) || 0;
  /* A title made entirely of stop words ("The Series", "Web Series Tamil") has nothing
   * to match on, so the listing cannot help — but that is still not an answer about
   * the *site*. Falling out to the shared judgement below keeps "we cannot tell you"
   * separate from "it is not there"; a bare `return null` here said the latter. */
  if (!wanted.length) return unreachableOr(null);
  let best = null;
  for (let page = 1; page <= SERIES_LIST_PAGES; page += 1) {
    const path = page === 1 ? SERIES_LISTING : `${SERIES_LISTING}?get-page=${page}`;
    let out;
    try { out = await getFromAny(hosts, path); } catch { continue; }
    // Reached only when the page was actually read: `continue` above is "we learned
    // nothing", which is exactly what must NOT count as an answer.
    answered = true;
    const entries = parseSeriesListing(out.html, out.url, hosts);
    if (!entries.length) break; // past the last page
    for (const entry of entries) {
      const score = listingScore(entry, wanted, wantYear);
      if (score > 0 && (!best || score > best.score)) best = { ...entry, score };
    }
    // A perfect word match with a year that agrees will not be beaten by later pages.
    if (best && best.score >= 1.5) break;
  }
  if (best) return best.url;
  /* Nothing matched. That is a fact only if the site actually answered: if every
   * request failed for a reason other than 404, we learned nothing, and returning
   * null here lets a caller remember "not on moviesda" for hours. */
  return unreachableOr(null);

  /** Null only when the site was actually asked. Throws when it was not. */
  function unreachableOr(result) {
    if (answered) return result;
    const error = new Error('moviesda did not answer — the search could not be completed');
    error.unreachable = true;
    throw error;
  }
}
