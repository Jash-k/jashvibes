/**
 * lib/jioPlayback.js — JioTV CDN token helpers.
 *
 * A JioTV stream URL (`…cdn.jio.com/bpk-tv/<rendition>/WDVLive/index.mpd`) is
 * only playable with a current `__hdnea__` token, which lives a few hours. The
 * token travels as a query parameter on the manifest and every segment; these
 * helpers normalise it, read its expiry and attach it to a URL.
 *
 * Pure module: shared by the server (resolve route, sync) and the player.
 */

export const JIO_REFERER = 'https://www.jiotv.co/';
export const JIO_USER_AGENT = 'plaYtv/7.1.5 (Linux;Android 13) ExoPlayerLib/2.11.6';

const JIO_STREAM_HOSTS = new Set([
  'jiotvmblive.cdn.jio.com',
  'jiotvpllive.cdn.jio.com',
  'jiotvbpklive.cdn.jio.com',
  'nw18live.cdn.jio.com',
]);

/** `__hdnea__=st=…~exp=…~acl=…~hmac=…` from a cookie field, a header or a URL. */
export function normalizeJioCookie(value = '') {
  let text = String(value || '').trim();
  if (!text) return '';

  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const token = url.searchParams.get('__hdnea__') || url.searchParams.get('hdnea');
      if (!token) return '';
      text = `__hdnea__=${token}`;
    } catch { return ''; }
  }

  try {
    if (/%(?:2F|3D|7E)/i.test(text)) text = decodeURIComponent(text);
  } catch {}

  text = text
    .replace(/^cookie\s*:\s*/i, '')
    .replace(/^["']|["']$/g, '')
    .trim();

  const match = text.match(/(?:^|[;\s])((?:__hdnea__|hdnea)=st=[^&;"'`\s]+)/i)
    || text.match(/^((?:__hdnea__|hdnea)=st=[^&;"'`\s]+)/i)
    || text.match(/(?:^|[;\s])(st=\d+~exp=\d+~acl=[^~\s;]+~hmac=[a-f0-9]+)/i)
    || text.match(/^(st=\d+~exp=\d+~acl=[^~\s;]+~hmac=[a-f0-9]+)/i);
  if (!match?.[1]) return '';

  const token = match[1].replace(/^hdnea=/i, '').replace(/^__hdnea__=/i, '');
  return token ? `__hdnea__=${token}` : '';
}

/** Epoch milliseconds the token expires, or null when it carries no expiry. */
export function getJioCookieExpiry(value = '') {
  const cookie = normalizeJioCookie(value);
  const match = cookie.match(/(?:^|~)exp=(\d+)(?:~|$)/i);
  if (!match?.[1]) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}

export function isJioCookieValid(value = '', minValidityMs = 90_000) {
  const cookie = normalizeJioCookie(value);
  if (!cookie) return false;
  const expiresAt = getJioCookieExpiry(cookie);
  return expiresAt == null || expiresAt > Date.now() + Math.max(0, Number(minValidityMs) || 0);
}

/** A token limited to one rendition path must not be sent to another path. */
export function isScopedJioCookie(value = '') {
  const cookie = normalizeJioCookie(value);
  return Boolean(cookie) && cookie.includes('acl=') && !cookie.includes('acl=/*');
}

/** Replace (never duplicate) the token on a URL. */
export function appendJioCookieToUrl(uri = '', value = '') {
  const cookie = normalizeJioCookie(value);
  const input = String(uri || '').trim();
  if (!input || !cookie) return input;

  const hashAt = input.indexOf('#');
  const withoutHash = hashAt >= 0 ? input.slice(0, hashAt) : input;
  const questionAt = withoutHash.indexOf('?');
  const path = questionAt >= 0 ? withoutHash.slice(0, questionAt) : withoutHash;
  const query = questionAt >= 0 ? withoutHash.slice(questionAt + 1) : '';
  const kept = query
    .split('&')
    .filter(Boolean)
    .filter((part) => !/^(?:__hdnea__|hdnea)=/i.test(part));
  kept.push(cookie);
  return `${path}?${kept.join('&')}`;
}

function getJioStreamHost(value = '') {
  try {
    return new URL(String(value || '')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isJioStreamUrl(value = '') {
  return JIO_STREAM_HOSTS.has(getJioStreamHost(value));
}

/** True for a stream served by the JioTV live CDN. */
export function isJioChannel(channel = {}, uri = '') {
  const candidate = String(uri || channel.url || '').trim();
  if (!candidate) return false;
  if (isJioStreamUrl(candidate)) return true;
  return /[?&](?:__hdnea__|hdnea)=/i.test(candidate);
}
