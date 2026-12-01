'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { sourceBrowseGroups } from '@/lib/live/sourceBrowse';
import { pickLandingGroup } from '@/lib/live/landing';

/**
 * Single full-catalogue fetch plus the currently tuned logical group.
 * Catalog/source/search switches are pure client-side filtering afterwards,
 * so tab changes make zero network calls. `reload()` re-fetches after an
 * owner write while preserving the tuned channel when it still exists.
 */
/** True when two logical groups would play exactly the same streams. */
function sameVariants(a, b) {
  const av = a?.variants || [];
  const bv = b?.variants || [];
  if (av.length !== bv.length) return false;
  return av.every((v, i) => v.channelId === bv[i].channelId && v.url === bv[i].url);
}

export default function useLiveCatalogue() {
  const [groups, setGroups] = useState([]);
  const [catalogs, setCatalogs] = useState([]);
  const [sources, setSources] = useState([]);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [activeLogical, setActiveLogical] = useState(null);

  // Last good list, so a background refresh never wipes what is on screen.
  const groupsRef = useRef([]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setStatus('loading');
    try {
      const res = await fetch('/api/live/channels', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || data?.ok === false) throw new Error(data?.error || 'Failed to load');
      const registry = Array.isArray(data.sources) ? data.sources : [];
      const playable = sourceBrowseGroups(data.logical || [], registry).filter((g) => g.variants?.some((v) => !!v.url));

      // FIX: a silent 60s refresh that comes back empty (e.g. health windows
      // lapsed for a moment) used to null the tuned channel and kill playback.
      if (silent && !playable.length && groupsRef.current.length) return;

      groupsRef.current = playable;
      setCatalogs(Array.isArray(data.catalogs) ? data.catalogs : []);
      setSources(registry);
      setGroups(playable);
      // FIX: keep the SAME object when the tuned channel did not change.
      // A fresh object every 60s re-triggered the player's resolve effect,
      // which restarted the stream once a minute.
      setActiveLogical((prev) => {
        const fresh = prev?.logicalId ? playable.find((g) => g.logicalId === prev.logicalId) : null;
        if (fresh) return sameVariants(prev, fresh) ? prev : fresh;
        if (prev && silent) return prev; // never yank playback on a background refresh
        return pickLandingGroup(playable);
      });
      // FIX: "empty" is not an error. LivePage renders a single empty state.
      setError('');
      setStatus('ready');
    } catch (e) {
      // Background refresh failures stay silent while we have a list.
      if (silent && groupsRef.current.length) return;
      setError(e.message || 'Could not load live channels');
      setStatus('error');
    }
  }, []);

  useEffect(() => { load(); }, [load, reloadKey]);
  useEffect(() => { const timer=setInterval(()=>{if(document.visibilityState==='visible')void load(true);},60_000);return()=>clearInterval(timer); },[load]);

  return {
    groups,
    catalogs,
    sources,
    status,
    error,
    setReloadKey,
    load,
    activeLogical,
    setActiveLogical,
  };
}
