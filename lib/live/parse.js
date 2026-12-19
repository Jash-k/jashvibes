/**
 * lib/live/parse.js — feed text in, normalised channel rows out.
 *
 * Two feed shapes are supported and nothing else:
 *   • M3U / M3U8 playlists (EXTINF + KODIPROP / EXTVLCOPT / EXTHTTP directives)
 *   • JSON arrays of channel objects (the JioTV+ style feeds)
 *
 * Every row comes back in ONE shape, so the sync never has to know which feed
 * it came from. Pure module: no database, no fetch.
 */

const TOKEN_PARAMS = ['__hdnea__', 'hdntl', 'hdnts'];

const PAIR_RX = /^[0-9a-f]{16,}:[0-9a-f]{16,}$/i;

/** `__hdnea__=…` carried in the URL query instead of a cookie field. */
export function tokenFromUrl(rawUrl = '') {
  try {
    const url = new URL(rawUrl);
    for (const param of TOKEN_PARAMS) {
      const value = url.searchParams.get(param);
      if (value) return `${param}=${value}`;
    }
  } catch { /* not a URL */ }
  return '';
}

/**
 * The canonical stream URL: the same URL without its expiring CDN token. Two
 * syncs of the same channel therefore produce the same row even though the
 * token changed, and the current token is attached again at play time.
 */
export function stripStreamToken(rawUrl = '') {
  const token = tokenFromUrl(rawUrl);
  if (!token) return { url: String(rawUrl || '').trim(), token: '' };
  try {
    const url = new URL(rawUrl);
    for (const param of TOKEN_PARAMS) url.searchParams.delete(param);
    return { url: url.toString(), token };
  } catch {
    return { url: String(rawUrl || '').trim(), token };
  }
}

/** hls | dash | ts | other, from the URL alone. */
export function detectFormat(rawUrl = '') {
  const text = String(rawUrl || '').toLowerCase();
  if (text.includes('.m3u8') || text.includes('m3u8')) return 'hls';
  if (text.includes('.mpd') || text.includes('/dash/')) return 'dash';
  if (/\.ts(\?|$)/.test(text)) return 'ts';
  return 'other';
}

/** A cookie field may hold the whole header or only the token value. */
export function normalizeCookie(value = '') {
  const text = String(value || '').trim();
  if (!text) return '';
  const match = text.match(/(?:__hdnea__|hdntl|hdnts)=[^;\s"']+/);
  if (match) return match[0];
  return text.includes('=') ? text : '';
}

function addKeyPairs(target, value) {
  const text = String(value || '');
  for (const part of text.split(',')) {
    const pair = part.trim();
    if (PAIR_RX.test(pair)) target.push(pair.toLowerCase());
  }
}

function unique(values = []) {
  return [...new Set(values.filter(Boolean))];
}

/* ------------------------------------------------------------------- M3U */

function startEntry(line) {
  const body = line.replace(/^#EXTINF\s*:?\s*/i, '');
  let quoted = false;
  let comma = -1;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { comma = index; break; }
  }
  const attrText = comma >= 0 ? body.slice(0, comma) : body;
  const attrs = {};
  for (const match of attrText.matchAll(/([\w-]+)\s*=\s*"([^"]*)"/g)) attrs[match[1].toLowerCase()] = match[2];
  const name = (comma >= 0 ? body.slice(comma + 1) : '').trim();
  return {
    name: name || attrs['tvg-name'] || '',
    altName: attrs['tvg-name-ta'] || attrs['tvg-name-tamil'] || '',
    logo: attrs['tvg-logo'] || '',
    group: attrs['group-title'] || '',
    language: attrs['tvg-language'] || attrs.language || '',
    region: attrs['tvg-region'] || '',
    tvgId: attrs['tvg-id'] || '',
    userAgent: attrs['http-user-agent'] || '',
    referer: attrs['http-referrer'] || attrs['http-referer'] || '',
    keys: [],
    licenseUrl: '',
    licenseType: '',
    cookie: '',
    headers: {},
    url: '',
  };
}

function applyDirective(entry, line) {
  if (!entry) return;
  const lower = line.toLowerCase();
  if (lower.startsWith('#kodiprop')) {
    // The value is a comma-separated list of kid:key pairs (one per DRM
    // period), so it runs to the end of the line — stopping at the first comma
    // kept only the first pair and left the other renditions undecryptable.
    const type = line.match(/license_type\s*=\s*(.+)$/i);
    if (type) { entry.licenseType = type[1].trim().toLowerCase(); return; }
    const match = line.match(/license_key\s*=\s*(.+)$/i);
    if (!match) return;
    const value = match[1].trim();
    if (/^https?:\/\//i.test(value)) entry.licenseUrl = value;
    else addKeyPairs(entry.keys, value);
    return;
  }
  if (lower.startsWith('#extvlcopt')) {
    const option = line.slice(line.indexOf(':') + 1);
    const split = option.indexOf('=');
    if (split < 0) return;
    const key = option.slice(0, split).trim().toLowerCase();
    const value = option.slice(split + 1).trim();
    if (key === 'http-user-agent') entry.userAgent = value;
    else if (key === 'http-referrer' || key === 'http-referer') entry.referer = value;
    else if (key === 'clearkey') addKeyPairs(entry.keys, value);
    return;
  }
  if (lower.startsWith('#exthttp')) {
    try {
      const headers = JSON.parse(line.slice(line.indexOf(':') + 1));
      if (headers.cookie) entry.cookie = String(headers.cookie);
      if (headers['user-agent']) entry.userAgent = String(headers['user-agent']);
      if (headers.referer || headers.referrer) entry.referer = String(headers.referer || headers.referrer);
    } catch { /* malformed EXTHTTP — ignore */ }
    return;
  }
  if (lower.startsWith('#kex-drm')) {
    const parts = line.split(':');
    if (parts.length >= 3 && /clearkey/i.test(parts[1])) addKeyPairs(entry.keys, parts[parts.length - 1]);
  }
}

/** Raw M3U entries (url not yet validated). */
export function parseM3u(text = '') {
  const entries = [];
  let current = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) { current = startEntry(line); continue; }
    if (line.startsWith('#')) { applyDirective(current, line); continue; }
    if (!current) continue;
    current.url = line;
    entries.push(current);
    current = null;
  }
  return entries;
}

/* ------------------------------------------------------------------ JSON */

function firstArray(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return null;
  for (const key of ['channels', 'data', 'items', 'list', 'streams']) {
    if (Array.isArray(data[key])) return data[key];
  }
  return Object.values(data).find(Array.isArray) || null;
}

function jsonRowToEntry(row = {}) {
  if (!row || typeof row !== 'object') return null;
  const pick = (...keys) => {
    for (const key of keys) {
      const value = row[key];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return '';
  };
  const keys = [];
  addKeyPairs(keys, pick('licenseKey', 'license_key', 'clearkey', 'clearkey_pairs', 'drmlicense'));
  for (const listKey of ['sportlink', 'keys', 'drm_keys', 'clearkeys']) {
    const list = row[listKey];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') addKeyPairs(keys, item);
      else if (item && typeof item === 'object') addKeyPairs(keys, `${item.kid || item.keyId || item.k || ''}:${item.k ?? item.key ?? ''}`);
    }
  }
  const keyId = pick('key_id', 'keyId', 'kid');
  const key = pick('key', 'k');
  if (keyId && key) addKeyPairs(keys, `${keyId}:${key}`);

  const licenseUrl = String(pick('license_url', 'licenseUrl', 'drm_url') || '');
  const headers = row.headers && typeof row.headers === 'object' && !Array.isArray(row.headers) ? row.headers : {};
  return {
    licenseType: String(pick('license_type', 'licenseType', 'drm_type', 'drmType') || '').trim().toLowerCase(),
    name: String(pick('name', 'title', 'channel_name', 'channelName') || '').trim(),
    altName: String(pick('name_ta', 'tamil_name', 'altName', 'name_ta_IN') || '').trim(),
    logo: String(pick('logo', 'logo_url', 'logoUrl', 'icon', 'tvg_logo') || '').trim(),
    group: String(pick('group', 'category', 'genre', 'channelCategoryId', 'group_title') || '').trim(),
    language: String(pick('language', 'lang', 'channelLanguageId') || '').trim(),
    region: String(pick('region', 'tvg_region') || '').trim(),
    tvgId: String(pick('tvg_id', 'tvgId', 'channel_id', 'id', 'raw_id') || '').trim(),
    url: String(pick('stream_url', 'streamUrl', 'url', 'link', 'stream', 'mpd', 'mpd_url', 'm3u8', 'playUrl', 'stream_link') || '').trim(),
    cookie: String(pick('cookie', 'Cookie') || headers.cookie || headers.Cookie || ''),
    keys,
    licenseUrl: /^https?:\/\//i.test(licenseUrl) ? licenseUrl : '',
    userAgent: String(pick('userAgent', 'user_agent', 'ua') || '').trim(),
    referer: String(pick('referer', 'referrer') || '').trim(),
    headers,
  };
}

/** Raw JSON entries. Throws when the payload is not a channel list. */
export function parseJsonFeed(text = '') {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Feed is not valid JSON');
  }
  const rows = firstArray(data);
  if (!rows) throw new Error('JSON feed has no channel array');
  return rows.map(jsonRowToEntry).filter(Boolean);
}

/* ------------------------------------------------------------- normalise */

function normalizeEntry(entry = {}) {
  const rawUrl = String(entry.url || '').trim();
  // Only plain HTTP(S) media can play in a browser: RTMP, RTSP, MMS and
  // YouTube pages are dropped here rather than becoming dead cards.
  if (!/^https?:\/\//i.test(rawUrl)) return null;
  if (/youtube\.com|youtu\.be|twitch\.tv|dailymotion\.com/i.test(rawUrl)) return null;
  const name = String(entry.name || '').replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const { url, token } = stripStreamToken(rawUrl);
  return {
    name: name.slice(0, 160),
    altName: String(entry.altName || '').trim().slice(0, 160),
    logo: /^https?:\/\//i.test(String(entry.logo || '')) ? String(entry.logo).trim() : '',
    group: String(entry.group || '').trim().slice(0, 120),
    language: String(entry.language || '').trim().slice(0, 40),
    region: String(entry.region || '').trim().slice(0, 160),
    tvgId: String(entry.tvgId || '').trim().slice(0, 120),
    url,
    format: detectFormat(url),
    cookie: normalizeCookie(entry.cookie) || token,
    keys: unique(entry.keys),
    licenseUrl: String(entry.licenseUrl || ''),
    licenseType: String(entry.licenseType || '').trim().toLowerCase(),
    userAgent: String(entry.userAgent || '').slice(0, 512),
    referer: String(entry.referer || '').slice(0, 512),
    headers: entry.headers && typeof entry.headers === 'object' ? entry.headers : {},
  };
}

/**
 * Parse feed text into normalised rows. The shape is detected from the text
 * itself (a leading `{`/`[` means JSON), so a source whose `type` was set
 * wrongly in the admin still syncs.
 */
export function parseFeed(text = '', type = 'm3u') {
  const body = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!body) throw new Error('Feed is empty');
  const looksJson = /^[[{]/.test(body);
  const raw = looksJson ? parseJsonFeed(body) : parseM3u(body);
  const rows = [];
  const seen = new Set();
  for (const entry of raw) {
    const row = normalizeEntry(entry);
    if (!row || seen.has(row.url)) continue;
    seen.add(row.url);
    rows.push(row);
  }
  return rows;
}
