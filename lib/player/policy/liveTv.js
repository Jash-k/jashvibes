/**
 * Live TV playback policy.
 *
 * One job: turn a stored channel row into something the engine can attach, and
 * offer exactly two recoveries when the origin refuses it —
 *
 *   1. Jio rows: ask the server for a current CDN token (and its keys) and reload.
 *   2. anything: retry through the server relay (/api/live-proxy), which adds
 *      the Cookie/Referer/User-Agent headers a browser cannot send and fixes
 *      mixed content (http:// streams on an https:// page).
 *
 * When neither is left, a hard refusal (401/403/404/410/451) is terminal, so
 * the page moves to the next stream instead of retrying a dead end.
 */

import { detectKind, mimeTypeFor } from '@/lib/player/kind';
import { RUNGS } from '@/lib/player/recovery';
import { proxyResponseBase } from '@/lib/player/httpProxy';
import { normalizeKeyMaterial } from '@/lib/player/policy/stream';
import {
  appendJioCookieToUrl,
  isJioChannel,
  isJioCookieValid,
  isScopedJioCookie,
  normalizeJioCookie,
} from '@/lib/jioPlayback';

/* ------------------------------------------------------------------- DRM */

/** ClearKey pairs from every place a feed may put them. */
export function buildClearKeys(channel = {}) {
  const clearKeys = {};
  const add = (rawKid, rawKey) => {
    const kid = normalizeKeyMaterial(rawKid);
    const key = normalizeKeyMaterial(rawKey);
    if (kid && key) clearKeys[kid] = key;
  };
  const license = String(channel?.licenseKey || '').trim();
  if (license.startsWith('{')) {
    try {
      const parsed = JSON.parse(license);
      if (Array.isArray(parsed.keys)) {
        for (const item of parsed.keys) add(item?.kid, item?.k ?? item?.key);
      } else {
        for (const [kid, key] of Object.entries(parsed.clearKeys || parsed)) add(kid, key);
      }
    } catch {}
  } else if (license && !/^https?:\/\//i.test(license)) {
    // "kid:key" or a comma-separated list of them.
    const entries = license.split(',').map((entry) => entry.trim()).filter(Boolean);
    for (const entry of entries) {
      const pair = entry.split(':');
      if (pair.length >= 2) add(pair[0], pair[pair.length - 1].trim().split(/\s+/)[0]);
    }
  }
  add(channel.keyId, channel.key);
  const headers = channel?.headers || {};
  const headerPairs = [headers.drmlicense, headers.drmLicense, headers['drm-license'], headers.clearkey_pairs, headers.clearkeyPairs]
    .map((value) => String(value || '').trim()).filter(Boolean).join(',');
  for (const entry of headerPairs.split(',')) {
    const pair = entry.trim().split(':');
    if (pair.length >= 2) add(pair[0], pair[pair.length - 1].trim().split(/\s+/)[0]);
  }
  return clearKeys;
}

/** `{ clearKeys }` when the feed gave keys, otherwise a licence server config. */
export function buildLiveDrm(channel = {}) {
  const clearKeys = buildClearKeys(channel);
  if (Object.keys(clearKeys).length) return { clearKeys };
  const license = String(channel?.licenseUrl || channel?.licenseKey || '').trim();
  if (!/^https?:\/\//i.test(license)) return {};
  const type = String(channel.licenseType || '').toLowerCase();
  const system = type.includes('clearkey') ? 'org.w3.clearkey'
    : type.includes('playready') ? 'com.microsoft.playready'
      : type.includes('fairplay') ? 'com.apple.fps'
        : 'com.widevine.alpha';
  return { servers: { [system]: license } };
}

/* --------------------------------------------------------------- helpers */

// Headers a browser refuses to send cross-origin. Anything else (Authorization,
// x-api-key, …) is attached directly and only relayed if the origin refuses it.
const FORBIDDEN_HEADER = /^(cookie|referer|referrer|origin|user-agent)$/i;
const DRM_META_HEADER = /^(?:drmscheme|drm-?license|clearkey_?pairs|licensekey|keyid|key|license_?type)$/i;

/** Headers that describe the DRM scheme rather than the HTTP request. */
function mediaHeaders(channel = {}) {
  const headers = { ...(channel.headers || {}) };
  if (channel.userAgent) headers['user-agent'] = channel.userAgent;
  if (channel.referer) headers.referer = channel.referer;
  for (const name of Object.keys(headers)) {
    if (DRM_META_HEADER.test(name)) delete headers[name];
  }
  return headers;
}

/** True when the row cannot be played browser-direct. */
function needsRelay(channel = {}) {
  if (channel.forceProxy) return true;
  if (/^http:\/\//i.test(String(channel.url || ''))) return true;
  if (channel.cookie || channel.referer || channel.userAgent) return true;
  return Object.keys(channel.headers || {}).some((name) => FORBIDDEN_HEADER.test(name));
}

function buildRelayUrl(uri = '', channel = {}) {
  const headers = mediaHeaders(channel);
  const params = new URLSearchParams({ u: uri });
  if (channel.cookie) params.set('ck', channel.cookie);
  if (headers['user-agent']) params.set('ua', headers['user-agent']);
  if (headers.referer) params.set('ref', headers.referer);
  const extra = { ...headers };
  delete extra['user-agent'];
  delete extra.referer;
  if (Object.keys(extra).length) params.set('hd', JSON.stringify(extra));
  return `/api/live-proxy?${params.toString()}`;
}

function restoreRelayUri(uri = '', origin = '') {
  try {
    const parsed = new URL(String(uri || ''), origin || 'http://localhost');
    if (parsed.pathname === '/api/live-proxy' && (!origin || parsed.origin === origin)) return parsed.searchParams.get('u') || uri;
  } catch {}
  return uri;
}

/** HTTP status behind a network-level refusal, or 0 when there is none. */
function refusedStatus(error) {
  const data = error?.data;
  if (Array.isArray(data)) {
    for (const item of data) {
      const status = Number(item);
      if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
    }
  }
  const match = String(error?.message || '').match(/\b([45]\d\d)\b/);
  return match ? Number(match[1]) : 0;
}

function mapLiveError(error, channel = {}) {
  if ([6000, 6001].includes(Number(error?.code)) && Object.keys(buildClearKeys(channel)).length) {
    return {
      code: error.code,
      kind: 'drm',
      retriable: false,
      action: 'none',
      message: 'This channel is encrypted with ClearKey, which needs desktop Chromium/Firefox or Android Chrome.',
    };
  }
  if ([1001, 1002].includes(Number(error?.code)) && /401|403|451/.test(String(error?.message || error?.data || ''))) {
    return { code: error.code, kind: 'network', retriable: true, action: 'refresh-token', message: 'The stream refused the request — recovering…', data: error?.data || [] };
  }
  return null;
}

/* ---------------------------------------------------------------- policy */

export function createLiveTvPolicy(channel = {}, options = {}) {
  const {
    fetchImpl,
    origin = typeof window !== 'undefined' ? window.location.origin : '',
    allowNativeHls = true,
  } = options;

  const usesJio = isJioChannel(channel);
  // Jio rows never start on the relay: the CDN judges the server's IP, and a
  // server outside India answers 451 for every viewer.
  const state = {
    relay: usesJio ? Boolean(channel.forceProxy) : needsRelay(channel),
    refreshed: false,
    jioCookie: '',
    accessSource: 'stored',
  };

  async function refreshFromServer() {
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    if (!doFetch || !channel.channelId) return '';
    try {
      const params = new URLSearchParams({ channelId: channel.channelId, refresh: '1' });
      const response = await doFetch(`/api/live/resolve?${params.toString()}`, { cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) return '';
      for (const field of ['licenseKey', 'licenseType', 'licenseUrl', 'url']) {
        if (data.channel?.[field]) channel[field] = data.channel[field];
      }
      state.accessSource = data.tokenSource || 'server';
      return normalizeJioCookie(data.cookie);
    } catch {
      return '';
    }
  }

  async function resolve({ force = false } = {}) {
    let jioCookie = '';
    if (usesJio) {
      jioCookie = normalizeJioCookie(channel.cookie);
      if (force || !isJioCookieValid(jioCookie, 10 * 60_000)) {
        const fresh = await refreshFromServer();
        if (fresh) jioCookie = fresh;
      }
      if (!isJioCookieValid(jioCookie, 0)) {
        const error = new Error('No current Jio token for this channel.');
        error.kind = 'drm';
        error.action = 'refresh-token';
        throw error;
      }
      state.jioCookie = jioCookie;
    }

    const drm = buildLiveDrm(channel);
    const hasDrmServers = Boolean(drm.servers && Object.keys(drm.servers).length);
    const hasClearKeys = Boolean(drm.clearKeys && Object.keys(drm.clearKeys).length);
    const scoped = isScopedJioCookie(jioCookie);
    const baseUrl = usesJio ? appendJioCookieToUrl(String(channel.url || ''), jioCookie) : String(channel.url || '');
    const kind = detectKind(baseUrl, { streamType: channel.format });

    const requestFilter = (requestType, request, ctx = {}) => {
      const types = ctx.shaka?.net?.NetworkingEngine?.RequestType || { MANIFEST: 0, SEGMENT: 1, LICENSE: 2 };
      const uri = request.uris?.[0] || '';

      if (requestType === types.LICENSE) {
        if (/^https?:\/\//i.test(uri)) {
          const params = new URLSearchParams({ u: uri });
          const headers = channel.headers || {};
          const auth = headers.Authorization || headers.authorization || '';
          if (auth) params.set('auth', String(auth));
          request.uris[0] = `/api/live-license?${params.toString()}`;
        }
        return;
      }

      let target = restoreRelayUri(uri, origin);
      if (usesJio) {
        // Shaka may hand us a relative segment reference; resolve it against
        // the real manifest, or the token below would never be attached.
        if (!/^https?:\/\//i.test(target)) {
          try { target = new URL(target, baseUrl).href; } catch { /* keep as is */ }
        }
        if (jioCookie && /^https?:\/\//i.test(target)) {
          const hasToken = /[?&](?:__hdnea__|hdnea)=/i.test(target);
          // A site-wide token (acl=/*) replaces whatever is in the URL; a
          // path-scoped one is only added where the URL has none.
          if (!hasToken || !scoped) target = appendJioCookieToUrl(target, jioCookie);
        }
      }

      if (state.relay && /^https?:\/\//i.test(target)) {
        request.uris[0] = buildRelayUrl(target, { ...channel, cookie: jioCookie || channel.cookie });
      } else {
        request.uris[0] = target;
        const headers = mediaHeaders(channel);
        for (const [name, value] of Object.entries(headers)) {
          if (FORBIDDEN_HEADER.test(name)) continue;
          request.headers ||= {};
          request.headers[name] = String(value);
        }
      }

      // A browser silently drops these; leaving them on the request only
      // makes Shaka think it asked for something it did not get.
      for (const name of Object.keys(request.headers || {})) {
        if (/^(user-agent|referer|referrer|cookie|origin)$/i.test(name)) delete request.headers[name];
      }
    };

    const responseFilter = (requestType, response) => {
      proxyResponseBase(requestType, response);
      if (!response?.uri) return;
      response.uri = restoreRelayUri(response.uri, origin);
    };

    const url = state.relay ? buildRelayUrl(baseUrl, { ...channel, cookie: jioCookie || channel.cookie }) : baseUrl;

    return {
      url,
      // Decide the manifest type from the ORIGIN url: a relay URL has no
      // extension and some origins label it text/plain.
      kind: kind === 'direct' ? 'auto' : kind,
      mimeType: kind === 'direct' ? undefined : mimeTypeFor(kind),
      live: true,
      allowNativeHls: allowNativeHls && !state.relay,
      drm,
      hasDrm: hasDrmServers || hasClearKeys,
      hasDrmServers,
      hasClearKeys,
      http: { requestFilter, responseFilter },
      meta: { jio: usesJio, channel: channel.name || channel.channelId, accessSource: state.accessSource },
    };
  }

  /** The one recovery still available for this variant, or null. */
  function pendingRecovery() {
    if (usesJio && !state.refreshed) {
      return { apply: () => { state.refreshed = true; }, message: 'Refreshing the Jio token…', retry: 'reload' };
    }
    if (!state.relay && /^https?:\/\//i.test(String(channel.url || ''))) {
      return { apply: () => { state.relay = true; }, message: 'Retrying through the server relay…', retry: 'reload' };
    }
    return null;
  }

  async function recover({ error = null } = {}) {
    // A 451 is the CDN refusing the viewer's region, not an expired token:
    // asking for a new token would only repeat it (and make the server re-read
    // every Jio feed), so the relay becomes the first recovery.
    if (usesJio && !state.refreshed && refusedStatus(error) === 451) state.refreshed = true;
    const next = pendingRecovery();
    if (!next) return null;
    next.apply();
    return { message: next.message, retry: next.retry };
  }

  function hasRecovery() {
    return Boolean(pendingRecovery());
  }

  return {
    name: 'live-tv',
    live: true,
    needsMuxjs: true,
    // /live keeps the channel grid beside the player; the ambient dim/blur
    // portal would blur the whole page once playback starts.
    ambient: false,
    mapError: (error) => mapLiveError(error, channel),
    startupAware: true,
    maxLadderMs: usesJio ? 20_000 : 45_000,
    ladder: [RUNGS.RETRY_STREAMING, RUNGS.REANCHOR, RUNGS.POLICY_RECOVER, RUNGS.RELOAD],
    isTerminal: (error) => {
      const code = Number(error?.code);
      if (code !== 1001 && code !== 1002) return false;
      if (![401, 403, 404, 410, 451].includes(refusedStatus(error))) return false;
      return !hasRecovery();
    },
    playerConfig: usesJio ? {
      manifest: { defaultPresentationDelay: 4 },
      streaming: { safeSeekOffset: 2, bufferingGoal: 10, rebufferingGoal: 2, lowLatencyMode: true, inaccurateManifestTolerance: 0, useNativeHlsForFairPlay: false },
      abr: { enabled: true, defaultBandwidthEstimate: 1_000_000, switchInterval: 2 },
    } : {
      manifest: { defaultPresentationDelay: 6 },
      streaming: {
        safeSeekOffset: 2, bufferingGoal: 12, rebufferingGoal: 2, bufferBehind: 10, lowLatencyMode: true,
        inaccurateManifestTolerance: 0, useNativeHlsForFairPlay: false,
        retryParameters: { maxAttempts: 3, baseDelay: 300, backoffFactor: 1.5, timeout: 8000 },
      },
      abr: { enabled: true, defaultBandwidthEstimate: 1_200_000, switchInterval: 4, bandwidthUpgradeTarget: 0.85, bandwidthDowngradeTarget: 0.95 },
    },
    loadTimeoutMs: usesJio ? 30_000 : 22_000,
    resolve,
    recover,
    hasRecovery,
    describe: () => ({ ...state }),
  };
}
