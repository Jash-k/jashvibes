/**
 * Media-kind + seek-window primitives for the unified player.
 *
 * Pure module: no React, no DOM globals, no imports. Safe to run in plain Node
 * and safe to import from both the engine and the chrome.
 */

const DIRECT_FILE_RX = /\.(mp4|webm|ogg|ogv|mp3|m4a|aac|opus|mkv|m4v|mov|avi|ts)(\?|#|%| |\/|$)/i;

export function isHlsUrl(url = '') {
  const lower = String(url || '').toLowerCase();
  return lower.includes('.m3u8') || lower.includes('m3u8') || lower.includes('/hls/');
}

function isDashUrl(url = '') {
  return String(url || '').toLowerCase().includes('.mpd');
}

function isDirectFileUrl(url = '') {
  return DIRECT_FILE_RX.test(String(url || ''));
}

/**
 * Resolve how a URL should be attached.
 * `streamType` is the hint the resolver API sends ('direct' | 'hls' | 'dash'
 * | 'video' | 'embed'); an explicit non-manifest hint still defers to a real
 * manifest URL, because Telegram/Stremio URLs sometimes carry both.
 */
export function detectKind(url = '', { streamType = '' } = {}) {
  if (isDashUrl(url)) return 'dash';
  if (isHlsUrl(url)) return 'hls';
  const hint = String(streamType || '').toLowerCase();
  if (hint === 'dash') return 'dash';
  if (hint === 'hls') return 'hls';
  if (hint === 'embed') return 'embed';
  return 'direct';
}

/**
 * Can this source be played by the custom <video> chrome at all?
 * 'embed' providers (iframe servers) are explicitly NOT playable here.
 */

export function mimeTypeFor(kind = '') {
  if (kind === 'hls') return 'application/x-mpegurl';
  if (kind === 'dash') return 'application/dash+xml';
  return undefined;
}

function nativeHlsSupported(doc = globalThis.document) {
  try {
    const probe = doc?.createElement?.('video');
    return Boolean(probe?.canPlayType?.('application/vnd.apple.mpegurl'));
  } catch {
    return false;
  }
}

/**
 * Can the page fetch and demux segments itself (MediaSource / ManagedMediaSource)?
 *
 * Chromium builds that answer "maybe" to canPlayType('application/vnd.apple.mpegurl')
 * (Android Chrome, desktop Chromium with the HLS flag) load the playlist through the
 * <video> element, and that path fetches segments as opaque `no-cors` media requests:
 * Opaque Response Blocking then refuses anything whose Content-Type is not media —
 * a `.ts` served as application/octet-stream, or any error page — with
 * net::ERR_BLOCKED_BY_ORB, and the element cannot send the Cookie/Referer/DRM
 * headers the live policy needs. MSE avoids all of that: Shaka fetches through
 * XHR/fetch, so CORS is checked normally and request filters apply.
 */
export function canUseMse(win = globalThis) {
  try {
    return typeof win?.MediaSource !== 'undefined' || typeof win?.ManagedMediaSource !== 'undefined';
  } catch {
    return false;
  }
}

/**
 * Does this source need Shaka?
 *   • DASH always (no browser ships native DASH)
 *   • HLS whenever MediaSource exists; native HLS is the fallback for the
 *     Apple platforms without MSE (iOS Safari), where Shaka cannot run
 *   • plain files never — native is cheaper and keeps seeking/snapshots simple
 */
export function needsEngine(url = '', kind = detectKind(url), { allowNativeHls = true } = {}) {
  if (kind === 'dash') return true;
  if (kind === 'hls') return !(allowNativeHls && !canUseMse() && nativeHlsSupported());
  return false;
}

/**
 * The range it is legal to seek inside.
 *
 * Two different failures hide here, and they want opposite rules:
 *
 *  • A live-style manifest (Stremio add-ons sometimes emit `duration: Infinity`)
 *    has no timeline at all — multiplying by `duration` mis-targets and the
 *    stream jumps to 0. Those need the `seekable` range.
 *  • A plain file (a Telegram-hosted MP4/MKV) reports `seekable` as *what has
 *    been buffered so far*. Clamping to that, as this function used to do for
 *    every source, turns "seek to 58:00" into "seek to 4 s" — the exact
 *    "seeking restarts from 0" complaint on single-file streams, with no error
 *    and nothing to retry. A finite `duration` is the seek range for those,
 *    because the browser fetches the byte range on demand.
 *
 * So: `duration` wins whenever it is finite, and `seekable` only overrides it
 * when the window has actually slid forward (DVR trimming the head). Returns
 * null when neither exists, which is what "no scrubber" means.
 */
export function readSeekWindow(el) {
  if (!el) return null;
  const duration = Number(el.duration);
  const finiteDuration = Number.isFinite(duration) && duration > 0;
  let win = null;
  try {
    const range = el.seekable;
    if (range && range.length) {
      const start = Number(range.start(0));
      const end = Number(range.end(range.length - 1));
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) win = { start, end };
    }
  } catch {}
  if (finiteDuration) {
    // DVR past the head of a finite file: honour the trimmed start, but never
    // let a half-downloaded buffer shorten the range you may seek into.
    if (win && win.start > 0.5) return { start: win.start, end: Math.max(win.end, duration) };
    return { start: 0, end: duration };
  }
  if (win) return win;
  return null;
}

export function clampToSeekWindow(el, time) {
  const win = readSeekWindow(el);
  const target = Number(time);
  if (!win || !Number.isFinite(target)) return null;
  return Math.min(Math.max(win.start, target), Math.max(win.start, win.end - 0.25));
}

/**
 * Live-ness is derived from the element, not from a page flag, so a "live"
 * feed with hours of DVR gets a scrubber and a mislabelled VOD manifest with
 * Infinity duration gets the LIVE badge.
 *
 * `minDvrSeconds`: how much seekable range is worth exposing (a 20 s window is
 * useless to scrub, so it stays a live badge).
 */
export function derivePlaybackModel(el, { minDvrSeconds = 120 } = {}) {
  const win = readSeekWindow(el);
  const duration = Number(el?.duration);
  const finiteDuration = Number.isFinite(duration) && duration > 0;
  const range = win ? win.end - win.start : 0;
  const dvrSeconds = finiteDuration ? 0 : Math.max(0, range);
  const live = !finiteDuration;
  const canSeek = Boolean(win && range > 0) && (finiteDuration || range >= minDvrSeconds);
  return { live, dvrSeconds, canSeek, window: win };
}

/** Whole seconds played inside the current seek window (0 when unknown). */

/** Progress 0..1 across the seek window, for the scrubber. */

/** Highest end time across every buffered range (0 when nothing is buffered). */
function readBufferedEnd(el) {
  try {
    const buffered = el?.buffered;
    if (!buffered || !buffered.length) return 0;
    let end = 0;
    for (let i = 0; i < buffered.length; i += 1) end = Math.max(end, Number(buffered.end(i)) || 0);
    return end;
  } catch {
    return 0;
  }
}

/**
 * Where a seek may legally land.
 *
 * By default this is `clampToSeekWindow`: a finite `duration` wins, because for a plain file
 * `seekable` only reports what has downloaded so far and treating that as the legal range silently
 * rewrote "jump to 58:00" into "jump to 4s".
 *
 * `coarse` is the exception, and it is earned rather than assumed: once a seek has been *proved* to be
 * refused (asked for X, landed nowhere near X, twice) the browser cannot resolve a jump in this file.
 * Two causes produce identical symptoms and both are outside our control: the server does not answer
 * byte-range requests, or the container has no usable seek index for a browser demuxer (an MKV/WebM
 * without `Cues`, which Chromium answers with a linear forward scan — i.e. it re-reads the file, which
 * is what looks like "the seek restarted at 0"). From then on the reachable range really is what has
 * been read, so a further drag is clamped to it instead of being traded for a reload at 0.
 */
export function clampSeekTarget(el, target, { coarse = false, lead = 5 } = {}) {
  const win = readSeekWindow(el);
  const value = Number(target);
  if (!win || !Number.isFinite(value)) return null;
  const from = win.start;
  if (!coarse) return Math.min(Math.max(from, value), Math.max(from, win.end - 0.25));
  const current = Number(el?.currentTime) || from;
  const reachable = Math.max(current + 1, readBufferedEnd(el) - Math.max(0.5, lead));
  const ceiling = Math.min(Math.max(from, win.end - 0.25), Math.max(from, reachable));
  return Math.min(Math.max(from, value), ceiling);
}

export function bufferedRatio(el) {
  const win = readSeekWindow(el);
  if (!win) return 0;
  const span = win.end - win.start;
  if (!(span > 0)) return 0;
  try {
    const buffered = el.buffered;
    if (!buffered || !buffered.length) return 0;
    const end = buffered.end(buffered.length - 1);
    return Math.min(1, Math.max(0, (end - win.start) / span));
  } catch {
    return 0;
  }
}
