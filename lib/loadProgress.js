/**
 * loadProgress — the clock and the arithmetic behind the loading ring.
 *
 * The rule the user asked for: *the circle finishing and the page being ready must be the
 * same moment*. A timer alone cannot promise that, and raw progress alone freezes at 60%
 * when one request hangs. So this module mixes the two:
 *
 *   floor    an exponential curve that always creeps forward, so the ring never looks dead.
 *            It half-slows while a request is still in flight.
 *   ceiling  the floor is capped at READY_CAP (92%). The ring *cannot* complete on its own —
 *            the last 8% belongs to the content actually arriving.
 *   close    once the section reports settled, the arc sweeps the last 8% over CLOSE_MS,
 *            and completing is exactly what lifts the blur and shows the page.
 *   escape   VEIL_MAX_MS. If a request never settles the ring still closes and the section
 *            keeps its own skeleton — a loader must never become a hostage situation.
 *
 * The 200 ms rule survives, and it is measured from the moment the new page commits, not from
 * the tap: a section whose content is already on screen when it commits (a restored cache, a
 * response the link warmed) never shows a ring at all, however long the route took to arrive.
 * The pressed link's own pending state is the feedback while the route is still coming.
 *
 * Scope: every route, no exceptions. Watch, the embed browser and Admin were briefly excluded
 * (they own their whole screen) and were then asked for as well, so the exclusion was removed
 * rather than left behind as a dead switch.
 *
 * What counts as "settled", in order:
 *   - the new page committed AND said its content is on screen (`noteReady`) — a section
 *     that restored a cache says so in its first effect, so a warm switch finishes at once;
 *   - the new page committed AND its first burst of /api requests is done (the normal case);
 *   - the new page committed AND asked for nothing within QUIET_MS (static page);
 *   - VEIL_MAX_MS passed, whatever the requests are doing.
 *
 * Three kinds of request are deliberately not "section content":
 *   - playback (`/api/live/resolve`, `/api/live/alternatives`, the proxy and licence calls);
 *   - a refresh that runs while the section already shows content (`{ background: true }`);
 *   - anything that was already in flight when the switch began — a request from the section
 *     being left must never hold the veil over the section being opened.
 *
 * Plain JS, no DOM, no React — `scripts/test-loading-system.cjs` exercises it directly.
 *
 * Two kinds of subscription, because the two consumers want different rates:
 *   subscribeLoad   coarse events: a load began, the veil became visible, the arc closed,
 *                   the load ended. The shell listens here, so a route switch never
 *                   re-renders the app sixty times a second.
 *   subscribeFrame  the arc position, every animation frame. Only the ring listens.
 */

export const VEIL_DELAY_MS = 200;    // nothing at all is shown before this (after the commit)
export const READY_CAP = 0.92;       // the arc never closes itself
export const CLOSE_MS = 180;         // ...it closes here, once content has landed
export const REVEAL_MS = 220;        // blur lift + veil fade (kept in step with globals.css)
export const VEIL_MAX_MS = 4000;     // a stuck request cannot hold the ring forever
const FLOOR_MS = 1100;        // calm pace while nothing is in flight
const FLOOR_SLOW_MS = 1900;   // half pace while a request is in flight
export const QUIET_MS = 160;         // committed, nothing in flight for this long = ready

/** Requests that are part of loading a section — not media streams, not the auth handshake. */
const TRACKED = /^\/api\//;
const UNTRACKED = [
  /^\/api\/health/,                  // uptime probe, fired by the keep-alive
  /^\/api\/auth/,                    // the unlock handshake, not section content
  /^\/api\/live-proxy/,              // byte streams: they last as long as playback does
  /^\/api\/live-license/,            // licence calls belong to playback too
  /^\/api\/live\/resolve/,          // tuning a channel, not opening the section
  /^\/api\/live\/alternatives/,     // ...and asking which other sources carry it
  /^\/api\/cron\//,
];

const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * The arc position, 0…1.
 * @param {{ elapsedMs?: number, settled?: boolean, settledAtMs?: number, pending?: number }} input
 */
export function arcProgress({ elapsedMs = 0, settled = false, settledAtMs = 0, pending = 0 } = {}) {
  const floorMs = pending > 0 ? FLOOR_SLOW_MS : FLOOR_MS;
  const floor = (1 - Math.exp(-Math.max(0, elapsedMs) / floorMs)) * READY_CAP;
  if (!settled) return Math.min(READY_CAP, floor);
  const since = Math.max(0, elapsedMs - settledAtMs);
  return Math.min(1, READY_CAP + (1 - READY_CAP) * (since / CLOSE_MS));
}

/** The 200 ms rule, in one place: `elapsedMs` is the wait since the new page committed. */
export function veilVisible({ active = false, elapsedMs = 0 } = {}) {
  return Boolean(active) && elapsedMs >= VEIL_DELAY_MS;
}

let session = null;
let loadId = 0;
let frameRequest = 0;
let finishTimer = 0;
let frameListeners = new Set();
const listeners = new Set();

const emit = () => { for (const fn of listeners) fn(); };

export function subscribeLoad(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function subscribeFrame(fn) {
  frameListeners.add(fn);
  return () => frameListeners.delete(fn);
}

const IDLE = Object.freeze({
  active: false, visible: false, progress: 0, phase: 'idle', label: '', href: '', done: false,
});

/** Pure read of where the current load is. Latches `settledAt` once so the close is smooth. */
export function readLoad() {
  if (!session) return IDLE;
  const elapsedMs = clock() - session.startedAt;
  const sinceCommit = session.committed ? clock() - session.committedAt : 0;
  // QUIET_MS after the commit is the grace the first burst of requests gets to register:
  // without it, "nothing is pending" is briefly true in the gap between the new page
  // mounting and its effects firing, and the ring would close a beat too early.
  const quiet = session.committed && sinceCommit >= QUIET_MS && session.pending === 0;
  // A section that reported its content on screen settles at once: there is nothing to wait for.
  const settled = Boolean(session.settledAt) || (session.committed && session.ready) || quiet || elapsedMs >= VEIL_MAX_MS;
  if (settled && !session.settledAt) session.settledAt = clock();
  const settledAtMs = session.settledAt ? session.settledAt - session.startedAt : 0;
  // The ring is only ever raised for a section that is still waiting VEIL_DELAY_MS after its
  // page committed, and once raised it stays until the arc has closed. Content that was
  // already on screen at the commit therefore never shows one.
  if (!session.shown && !session.settledAt && veilVisible({ active: session.committed, elapsedMs: sinceCommit })) session.shown = true;
  const progress = settled && !session.shown
    ? 1
    : arcProgress({ elapsedMs, settled, settledAtMs, pending: session.pending });
  return {
    active: true,
    visible: session.shown,
    progress,
    phase: progress >= 1 ? 'done' : settled ? 'closing' : 'loading',
    done: progress >= 1,
    label: session.label,
    href: session.href,
  };
}

function tickFrame() {
  if (!session) { stopClock(); return; }
  frameRequest = requestAnimationFrame(tickFrame);
  const load = readLoad();
  for (const fn of frameListeners) fn(load);
  if (load.visible && !session.visibleSent) { session.visibleSent = true; emit(); }
  if (load.done && !session.doneSent) {
    session.doneSent = true;
    emit();
    stopClock();
    clearTimeout(finishTimer);
    finishTimer = setTimeout(finishLoad, REVEAL_MS);
  }
}

function startClock() {
  if (frameRequest || typeof requestAnimationFrame !== 'function') return;
  frameRequest = requestAnimationFrame(tickFrame);
}

function stopClock() {
  if (frameRequest) cancelAnimationFrame(frameRequest);
  frameRequest = 0;
}

/**
 * A section is being opened. Called by the pressed link the instant Next reports pending —
 * which is *before* the new page exists, so the section still on screen is the one that
 * gets blurred, exactly as asked.
 */
export function beginPendingLoad({ href = '', label = 'section' } = {}) {
  clearTimeout(finishTimer);
  loadId += 1;
  session = {
    id: loadId,
    href,
    label,
    startedAt: clock(),
    committed: false,
    committedAt: 0,
    settledAt: 0,
    pending: 0,
    ready: false,
    shown: false,
    owned: new Set(),
    visibleSent: false,
    doneSent: false,
  };
  emit();
  startClock();
  return session;
}

/** The new page is mounted. Its data has not necessarily arrived yet. */
export function noteCommitted(href = '') {
  if (!session) return;
  session.committed = true;
  session.committedAt = clock();
  if (href && !session.href) session.href = href;
  emit();
}

/**
 * The section's own content is on screen — restored from a cache, warmed before the click, or
 * just fetched. May be called before the commit lands (a page's effects run before the shell's):
 * it is latched and takes effect once the route has committed.
 */
export function noteReady() {
  if (!session || session.ready) return;
  session.ready = true;
  emit();
}

/**
 * Back button, a cancelled navigation, a route that never committed.
 *
 * Tagged with the id of the load the caller began: tapping two sections in quick succession
 * starts a second load, and the first link's "pending" going false must not cancel it.
 */
export function abortLoad(id) {
  if (!session || session.committed) return;
  if (id !== undefined && session.id !== id) return;
  finishLoad();
}

export function finishLoad() {
  if (!session) return;
  clearTimeout(finishTimer);
  stopClock();
  session = null;
  emit();
}

/**
 * A request that was started before this switch — a warm the link fired on hover — and is
 * being waited on by the section now. It counts as this load's request for as long as it is
 * in flight; one that has already answered settles in the same tick and holds nothing.
 */
export function notePending(promise) {
  if (!session) return promise;
  const id = `pending:${++loadId}`;
  noteFetch(1, id);
  const done = () => noteFetch(-1, id);
  promise.then(done, done);
  return promise;
}

/**
 * One tracked request started (+1) or finished (-1).
 *
 * `id` identifies the request so a request that began before this switch can be ignored:
 * only requests this load started (`owned`) hold the ring open. Callers that pass no id
 * (the tests) are counted unconditionally.
 */
export function noteFetch(delta, id) {
  if (!session) return;
  if (delta > 0) {
    session.pending += 1;
    if (id !== undefined) session.owned.add(id);
    return;
  }
  if (id !== undefined && !session.owned.delete(id)) return;
  session.pending = Math.max(0, session.pending - 1);
}

/**
 * Only same-origin `/api/…` requests count. The origin check is not decoration: a provider
 * call to someone else's `/api/…` would otherwise be scored as section data (found by the
 * test in `scripts/test-loading-system.cjs` while writing this).
 */
export function shouldTrack(url = '', init = null) {
  // A refresh behind content that is already on screen is not part of opening the section.
  if (init && init.background === true) return false;
  try {
    const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
    const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost';
    const parsed = new URL(url, base);
    if (parsed.origin !== origin) return false;
    if (!TRACKED.test(parsed.pathname)) return false;
    return !UNTRACKED.some((rule) => rule.test(parsed.pathname));
  } catch { return false; }
}

/** Test seam: wipe state without touching the fetch tracker. */
export function __resetLoadProgress() {
  clearTimeout(finishTimer);
  stopClock();
  session = null;
  listeners.clear();
  frameListeners.clear();
}

/** Counts in-flight section requests. Installed once by the shell. */
let trackerInstalled = false;
export function installFetchTracker() {
  if (trackerInstalled || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  trackerInstalled = true;
  const original = window.fetch;
  let nextRequestId = 0;
  window.fetch = function trackedFetch(input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (!shouldTrack(url, init)) return original.call(this, input, init);
    const id = ++nextRequestId;
    noteFetch(1, id);
    return original.call(this, input, init).finally(() => noteFetch(-1, id));
  };
}
