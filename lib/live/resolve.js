/**
 * lib/live/resolve.js — the server side of "play this channel".
 *
 * Returns everything the player needs for ONE stream: the URL (with a current
 * Jio token when the row is a Jio stream), the ClearKey pairs, whether the
 * browser can play it directly or must go through the relay, and when the
 * token expires. It never decides whether a channel is "healthy" — that is
 * the player's job, by trying.
 */

import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { safeFetch, readLimitedText } from '@/lib/server/safeFetch';
import { buildClearKeys, buildLiveDrm } from '@/lib/player/policy/liveTv';
import {
  appendJioCookieToUrl,
  getJioCookieExpiry,
  isJioChannel,
  isJioCookieValid,
  normalizeJioCookie,
} from '@/lib/jioPlayback';
import { lookupJioToken } from '@/lib/live/jioToken';

const FRESH_FOR_MS = 10 * 60_000;
// Headers a browser refuses to send cross-origin; anything else can go direct.
const FORBIDDEN_HEADER = /^(cookie|referer|referrer|origin|user-agent)$/i;
const SNIFF_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/** Can a browser play this row directly, or does it need the server relay? */
export function needsRelay(channel = {}) {
  if (channel.forceProxy) return true;
  // The Jio CDN judges the requester's IP; a relay outside India answers 451.
  if (isJioChannel(channel)) return false;
  if (/^http:\/\//i.test(String(channel.url || ''))) return true;
  if (channel.cookie || channel.referer || channel.userAgent) return true;
  return Object.keys(channel.headers || {}).some((name) => FORBIDDEN_HEADER.test(name));
}

export function buildRelayUrl(uri = '', channel = {}) {
  const params = new URLSearchParams({ u: uri });
  if (channel.cookie) params.set('ck', channel.cookie);
  if (channel.userAgent) params.set('ua', channel.userAgent);
  if (channel.referer) params.set('ref', channel.referer);
  const extra = { ...(channel.headers || {}) };
  delete extra['user-agent'];
  delete extra.referer;
  if (Object.keys(extra).length) params.set('hd', JSON.stringify(extra));
  return `/api/live-proxy?${params.toString()}`;
}

/**
 * A feed URL without a manifest extension may still be HLS or DASH. Read the
 * first bytes once per URL and remember the answer.
 */
const sniffed = new Map();
async function sniffFormat(url = '') {
  if (sniffed.has(url)) return sniffed.get(url);
  let format = 'other';
  try {
    const response = await safeFetch(url, {
      headers: { 'user-agent': SNIFF_UA, range: 'bytes=0-2047' },
      timeoutMs: 6_000,
      cache: 'no-store',
    });
    const text = (await readLimitedText(response, 4096)).trimStart();
    if (text.startsWith('#EXTM3U')) format = 'hls';
    else if (text.startsWith('<?xml') || text.startsWith('<MPD')) format = 'dash';
    else if (text.charCodeAt(0) === 0x47) format = 'ts';
  } catch { /* unknown stays unknown */ }
  if (sniffed.size > 500) sniffed.clear();
  sniffed.set(url, format);
  return format;
}

/**
 * @returns {{ok:true, channel, playUrl, originUrl, cookie, drm, clearKeys, format, needsProxy, expiresAt, tokenSource}}
 *        | {{ok:false, status, code, error, retryable}}
 */
export async function resolveChannel(channelId = '', { force = false } = {}) {
  const doc = await LiveChannel.findOne({ channelId }).lean();
  if (!doc || doc.hidden || !doc.url) {
    return { ok: false, status: 404, code: 'NOT_FOUND', retryable: false, error: 'This channel has no playable stream. Re-sync its source in Admin → TV.' };
  }
  if (doc.sourceId !== 'manual') {
    const source = await LiveSource.findOne({ sourceId: doc.sourceId, enabled: true }).select('sourceId').lean();
    if (!source) return { ok: false, status: 503, code: 'SOURCE_DISABLED', retryable: false, error: 'This source is disabled.' };
  }

  const keys = Array.isArray(doc.keys) ? doc.keys : [];
  const channel = {
    id: doc.channelId,
    channelId: doc.channelId,
    sourceId: doc.sourceId,
    name: doc.name,
    logo: doc.logo || '',
    url: doc.url,
    format: doc.format || 'other',
    keyId: '',
    key: '',
    licenseKey: keys.join(','),
    licenseType: keys.length ? 'clearkey' : (doc.licenseType || ''),
    licenseUrl: doc.licenseUrl || '',
    cookie: normalizeJioCookie(doc.cookie),
    userAgent: doc.userAgent || '',
    referer: doc.referer || '',
    headers: doc.headers || {},
    forceProxy: Boolean(doc.forceProxy),
  };

  let tokenSource = 'stored';
  if (isJioChannel(channel)) {
    // A row with no key of its own also asks the feeds: another feed may list
    // the same rendition with its ClearKey pair.
    if (force || !keys.length || !isJioCookieValid(channel.cookie, FRESH_FOR_MS)) {
      const hit = await lookupJioToken(channel.url, { force }).catch(() => null);
      if (hit && isJioCookieValid(hit.cookie, FRESH_FOR_MS)) {
        channel.cookie = hit.cookie;
        if (hit.keys?.length) {
          channel.licenseKey = hit.keys.join(',');
          channel.licenseType = 'clearkey';
        }
        tokenSource = `feed:${hit.sourceId}`;
      }
    }
    if (!isJioCookieValid(channel.cookie, 0)) {
      return { ok: false, status: 503, code: 'NO_TOKEN', retryable: true, error: 'No current Jio token for this channel.' };
    }
  } else if (channel.format === 'other') {
    channel.format = await sniffFormat(channel.url);
  }

  const originUrl = isJioChannel(channel) ? appendJioCookieToUrl(channel.url, channel.cookie) : channel.url;
  const relay = needsRelay(channel);
  return {
    ok: true,
    channel,
    playUrl: relay ? buildRelayUrl(originUrl, channel) : originUrl,
    originUrl,
    cookie: channel.cookie,
    drm: buildLiveDrm(channel),
    clearKeys: buildClearKeys(channel),
    format: channel.format,
    needsProxy: relay,
    expiresAt: getJioCookieExpiry(channel.cookie) || 0,
    tokenSource,
  };
}
