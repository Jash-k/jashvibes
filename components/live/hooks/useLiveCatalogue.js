'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { pickLandingGroup } from '@/lib/live/landing';

/** The viewer's own choice of source, remembered on this device. */
const SOURCE_KEY = 'jash_live_source';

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
 * One full-catalogue fetch plus the currently tuned channel. Scope, category
 * and search are pure client-side filters afterwards, so every tab switch
 * makes zero network calls. `load()` re-fetches after an admin write and
 * keeps the tuned channel when it still exists.
 *
 * The catalogue is always ONE source: the viewer's own choice (`chooseSource`,
 * remembered on the device) or the admin's default. Switching source is a
 * manual act — nothing here ever changes source on its own.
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

  const load = useCallback(async (silent = false) => {
    if (!silent) setStatus('loading');
    try {
      const res = await fetch(`/api/live/channels?scope=all&source=${encodeURIComponent(sourceRequestRef.current)}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || data?.ok === false) throw new Error(data?.error || 'Failed to load');
      const list = Array.isArray(data.channels) ? data.channels : [];
      if (silent && !list.length && channelsRef.current.length) return;

      channelsRef.current = list;
      setCategories(Array.isArray(data.categories) ? data.categories : []);
      setSources(Array.isArray(data.sources) ? data.sources : []);
      setSource(String(data.source || ''));
      setSourceLabel(String(data.sourceLabel || ''));
      setDefaultSource(String(data.defaultSource || ''));
      setChannels(list);
      setActive((prev) => {
        const fresh = prev?.id ? list.find((group) => group.id === prev.id) : null;
        // Keep the SAME object when nothing about the tuned channel changed:
        // a fresh object re-runs the player's resolve and restarts the stream.
        // A source switch keeps the channel when the new source has it too.
        if (fresh) return sameVariants(prev, fresh) ? prev : fresh;
        if (prev && silent) return prev; // never yank playback on a background refresh
        const wanted = preferredRef.current;
        if (wanted) {
          const target = list.find((group) => group.variants?.some((variant) => variant.channelId === wanted));
          if (target) return target;
        }
        return pickLandingGroup(list);
      });
      setError('');
      setStatus('ready');
    } catch (e) {
      if (silent && channelsRef.current.length) return;
      setError(e.message || 'Could not load live channels');
      setStatus('error');
    }
  }, []);

  useEffect(() => { load(); }, [load, reloadKey, sourceRequest]);
  // A quiet refresh every five minutes, so an admin edit shows up on a tab
  // that stays open. Tokens are resolved per play, so nothing needs this
  // sooner, and the catalogue is a large response.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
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
