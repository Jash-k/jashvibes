'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pickLandingGroup } from '@/lib/live/landing';
import { readSessionCache, writeSessionCache } from '@/lib/clientCache';
import { takeWarm } from '@/lib/sectionWarm';
import { readApi, isAbort } from '@/lib/apiRead';

/** The viewer's own choice of source, remembered on this device. */
const SOURCE_KEY = 'jash_live_source';
/**
 * The catalogue of the source last seen, per source. Ten minutes is the same order as the
 * server's own cache, and tokens are resolved per play, so a restored list never plays a
 * stale stream — it only saves the wait for the list itself.
 */
const CACHE_KEY = 'jash:live:catalogue:v1';
const CACHE_TTL = 10 * 60 * 1000;

const cacheKey = (source) => `${CACHE_KEY}:${source || 'default'}`;
const catalogueUrl = (source) => `/api/live/channels?scope=all&source=${encodeURIComponent(source)}`;

function readStoredSource() {
  try { return window.localStorage.getItem(SOURCE_KEY) || ''; } catch { return ''; }
}
function writeStoredSource(id) {
  try {
    if (id) window.localStorage.setItem(SOURCE_KEY, id);
    else window.localStorage.removeItem(SOURCE_KEY);
  } catch { /* private mode: the choice lasts for this visit only */ }
}

/** True when two cards would play exactly the same streams. */
function sameVariants(a, b) {
  const av = a?.variants || [];
  const bv = b?.variants || [];
  if (av.length !== bv.length) return false;
  return av.every((variant, index) => variant.channelId === bv[index].channelId);
}

/**
 * Which channel stays tuned after a list arrives. Keeps the SAME object when nothing about
 * the tuned channel changed: a fresh object re-runs the player's resolve and restarts the
 * stream. A source switch keeps the channel when the new source has it too.
 */
function nextActive(prev, list, silent, preferred) {
  const fresh = prev?.id ? list.find((group) => group.id === prev.id) : null;
  if (fresh) return sameVariants(prev, fresh) ? prev : fresh;
  if (prev && silent) return prev; // never yank playback on a background refresh
  if (preferred) {
    const target = list.find((group) => group.variants?.some((variant) => variant.channelId === preferred));
    if (target) return target;
  }
  return pickLandingGroup(list);
}

/** The last catalogue for this source, when it is still fresh. */
function restore(source, preferred) {
  const cached = readSessionCache(cacheKey(source), CACHE_TTL);
  if (!Array.isArray(cached?.channels) || !cached.channels.length) return null;
  return {
    channels: cached.channels,
    categories: Array.isArray(cached.categories) ? cached.categories : [],
    sources: Array.isArray(cached.sources) ? cached.sources : [],
    source: String(cached.source || ''),
    sourceLabel: String(cached.sourceLabel || ''),
    defaultSource: String(cached.defaultSource || ''),
    active: nextActive(null, cached.channels, false, preferred),
    etag: String(cached.etag || ''),
  };
}

// Restoring a cache is a layout effect: the section must paint its channels, not a loading
// state, on the first frame of a switch. On the server there is nothing to restore.
const useRestoreEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * One full-catalogue fetch plus the currently tuned channel. Scope, category
 * and search are pure client-side filters afterwards, so every tab switch
 * makes zero network calls. `load()` re-fetches after an admin write and
 * keeps the tuned channel when it still exists.
 *
 * The catalogue is always ONE source: the viewer's own choice (`chooseSource`,
 * remembered on the device) or the admin's default. Switching source is a
 * manual act — nothing here ever changes source on its own.
 *
 * A section switch restores the last catalogue for that source before the first paint and
 * then refreshes it in the background, so the ring has nothing to wait for.
 */
export default function useLiveCatalogue(preferredChannelId = '') {
  const [channels, setChannels] = useState([]);
  const [categories, setCategories] = useState([]);
  const [sources, setSources] = useState([]);
  const [source, setSource] = useState('');
  const [sourceLabel, setSourceLabel] = useState('');
  const [defaultSource, setDefaultSource] = useState('');
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [active, setActive] = useState(null);
  // Read once on the client; never rendered, so it cannot break hydration.
  const [sourceRequest, setSourceRequest] = useState(() => (typeof window === 'undefined' ? '' : readStoredSource()));

  // Last good list, so a background refresh never wipes what is on screen.
  const channelsRef = useRef([]);
  // /live?channel=<id> — read through a ref so `load` keeps a stable identity.
  const preferredRef = useRef(preferredChannelId);
  preferredRef.current = preferredChannelId;
  const sourceRequestRef = useRef(sourceRequest);
  sourceRequestRef.current = sourceRequest;
  // Whether the list on screen came from the cache: then the fetch that follows is a refresh.
  const restoredRef = useRef(false);
  const etagsRef = useRef(new Map());

  const load = useCallback(async ({ refresh = false } = {}) => {
    if (!refresh) setStatus('loading');
    const requested = sourceRequestRef.current;
    try {
      const url = catalogueUrl(requested);
      const etag = refresh && channelsRef.current.length ? etagsRef.current.get(requested) : '';
      const res = await ((!etag && takeWarm(url)) || fetch(url, { cache: 'no-store', background: refresh, headers: etag ? { 'If-None-Match': etag } : {} }));
      if (res.status === 304 && etag) { setError(''); setStatus('ready'); return; }
      /* A catalogue fetch that lands on a gateway page is HTML, and `res.json()` on it
       * threw `Unexpected token '<'` into this hook's error state — the Live page showed
       * a parser complaint as its status. `readApi` says what actually happened. */
      const data = await readApi(res, { what: 'The Live TV catalogue' });
      if (!res.ok || data?.ok === false) throw new Error(data?.error || 'The Live TV catalogue could not be loaded.');
      const list = Array.isArray(data.channels) ? data.channels : [];
      if (refresh && !list.length && channelsRef.current.length) return;

      const next = {
        channels: list,
        categories: Array.isArray(data.categories) ? data.categories : [],
        sources: Array.isArray(data.sources) ? data.sources : [],
        source: String(data.source || ''),
        sourceLabel: String(data.sourceLabel || ''),
        defaultSource: String(data.defaultSource || ''),
        etag: res.headers.get('etag') || '',
      };
      etagsRef.current.set(requested, next.etag);
      channelsRef.current = list;
      setCategories(next.categories);
      setSources(next.sources);
      setSource(next.source);
      setSourceLabel(next.sourceLabel);
      setDefaultSource(next.defaultSource);
      setChannels(list);
      setActive((prev) => nextActive(prev, list, refresh, preferredRef.current));
      writeSessionCache(cacheKey(requested), next);
      setError('');
      setStatus('ready');

    } catch (e) {
      if (refresh && channelsRef.current.length) return;
      // A cancelled load is not a failure: the next navigation loads its own list.
      if (isAbort(e)) return;
      setError(e.message || 'Could not load live channels');
      setStatus('error');
    }
  }, []);

  // Before the first paint: the source's last catalogue, if it is still fresh.
  useRestoreEffect(() => {
    const cached = restore(sourceRequestRef.current, preferredRef.current);
    restoredRef.current = Boolean(cached);
    if (!cached) return;
    etagsRef.current.set(sourceRequestRef.current, cached.etag);
    channelsRef.current = cached.channels;
    setCategories(cached.categories);
    setSources(cached.sources);
    setSource(cached.source);
    setSourceLabel(cached.sourceLabel);
    setDefaultSource(cached.defaultSource);
    setChannels(cached.channels);
    setActive((prev) => nextActive(prev, cached.channels, false, preferredRef.current));
    setStatus('ready');

  }, [sourceRequest]);

  useEffect(() => { load({ refresh: restoredRef.current }); }, [load, reloadKey, sourceRequest]);
  // A quiet refresh every five minutes, so an admin edit shows up on a tab
  // that stays open. Tokens are resolved per play, so nothing needs this
  // sooner, and the catalogue is a large response.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load({ refresh: true });
    }, 300_000);
    return () => clearInterval(timer);
  }, [load]);

  const chooseSource = useCallback((sourceId) => {
    const next = String(sourceId || '');
    writeStoredSource(next);
    sourceRequestRef.current = next;
    setSourceRequest(next);
  }, []);

  return {
    channels, categories, sources, source, sourceLabel, defaultSource,
    status, error, setReloadKey, load, active, setActive, chooseSource,
  };
}
