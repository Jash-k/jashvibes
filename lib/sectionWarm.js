'use client';

/**
 * sectionWarm — the data half of warming a section switch.
 *
 * `SectionLink` already warms the *route* (its JS chunks and its RSC payload) on intent and
 * once on idle. That only removes the commit wait; the section then fetches its catalogue and
 * the ring waits for it. This module warms the *data*: the same GET the section is about to
 * make is started early and handed to the section as a ready-made `Response`, so by the time
 * the page mounts there is often nothing left to wait for.
 *
 * Four rules keep it honest:
 *   - the URL handed over is exactly the URL the section asks for, so a warmed response is
 *     indistinguishable from a fresh one;
 *   - a warm request is `{ background: true }`: it must never hold the ring open for the
 *     section the viewer is currently on;
 *   - a response is handed to exactly one consumer (`takeWarm` removes it). A second visit
 *     fetches for itself, and every section still refreshes behind what it shows;
 *   - a warm that is still in flight when it is claimed is counted as the section's own
 *     request, so the ring waits for the content it is about to show.
 *
 * Heavy sections (the Vault summary is megabytes) are warmed on intent only. Everything else
 * is also warmed once on idle, which is the same budget the route prefetch already spends.
 */

import { notePending } from '@/lib/loadProgress';

const WARM_TTL_MS = 45_000;
const MAX_ENTRIES = 16;

/** url -> { at, promise<Response> } */
const entries = new Map();

function prune() {
  const now = Date.now();
  for (const [url, entry] of entries) {
    if (now - entry.at > WARM_TTL_MS) entries.delete(url);
  }
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
}

function connectionAllowsWarming() {
  if (typeof navigator === 'undefined') return false;
  const connection = navigator.connection;
  return !connection?.saveData && !/2g/.test(connection?.effectiveType || '');
}

/** The Live catalogue URL the viewer will ask for, including their own source choice. */
function liveCatalogueUrl() {
  let source = '';
  try { source = window.localStorage.getItem('jash_live_source') || ''; } catch { /* private mode */ }
  return `/api/live/channels?scope=all&source=${encodeURIComponent(source)}`;
}

/**
 * What a section needs before it can paint.
 * `idle: false` → warmed on intent only (hover, focus, touch).
 */
const SECTION_URLS = {
  '/': { idle: true, urls: () => ['/api/tamilmv?page=1&limit=15'] },
  '/live': { idle: true, urls: () => [liveCatalogueUrl()] },
  '/music': {
    idle: true,
    urls: () => [
      '/api/music/home',
      '/api/music/new?limit=48',
      '/api/music/albums?q=Tamil&limit=48',
      '/api/music/trending?limit=48',
    ],
  },
  '/extras': { idle: true, urls: () => ['/api/embed-sites'] },
  '/vault': { idle: false, urls: () => ['/api/vault?view=summary'] },
};

function sectionKey(href = '') {
  const path = String(href || '').split('?')[0].split('#')[0];
  return Object.prototype.hasOwnProperty.call(SECTION_URLS, path) ? path : '';
}

/** Start one GET now. A fresh or in-flight entry for the same URL is left alone. */
export function warmUrl(url) {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  const existing = entries.get(url);
  if (existing && Date.now() - existing.at <= WARM_TTL_MS) return;
  const promise = fetch(url, { cache: 'no-store', background: true });
  // Handled here so an unclaimed warm that fails never becomes an unhandled rejection;
  // the consumer that takes it still sees the rejection.
  promise.catch(() => { if (entries.get(url)?.promise === promise) entries.delete(url); });
  entries.set(url, { at: Date.now(), promise });
  prune();
}

/**
 * Warm the data of a section. `idle` skips the sections whose payload is too large to fetch
 * speculatively and skips everything on save-data / 2G connections.
 */
export function warmSection(href, { idle = false } = {}) {
  if (typeof window === 'undefined' || !connectionAllowsWarming()) return;
  const key = sectionKey(href);
  const section = SECTION_URLS[key];
  if (!section || (idle && !section.idle)) return;
  // The section already on screen has fetched its own data: a second copy would never be
  // claimed. (Hovering its own link still warms, because that is a deliberate act.)
  if (idle && window.location?.pathname === key) return;
  for (const url of section.urls()) warmUrl(url);
}

/**
 * The warmed response for `url`, if one was started recently and has not been claimed.
 * Returns a promise of the same `Response` the section would have fetched itself.
 */
export function takeWarm(url) {
  const entry = entries.get(url);
  if (!entry) return null;
  entries.delete(url);
  return Date.now() - entry.at <= WARM_TTL_MS ? notePending(entry.promise) : null;
}

/** Test seam. */
export function __resetSectionWarm() {
  entries.clear();
}
