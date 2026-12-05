'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { LIVE_CATEGORIES } from '@/lib/live/categories';
import { groupMatches } from '@/lib/live/catalogue';
import LivePlayer from './Player';
import useIsDesktop from './hooks/useIsDesktop';
import useFavourites from './hooks/useFavourites';
import useAdminSession from './hooks/useAdminSession';
import useLiveCatalogue from './hooks/useLiveCatalogue';
import { CategoryChips, CategoryRail, ChannelCard, HomeLink, ScopeToggle, SourceSelect } from './bits/channelBits';

/** Channel cards mounted at once; the rest arrive as the list is scrolled. */
const GRID_PAGE = 120;

/**
 * LivePage — one locked viewport: category rail · player · channel grid.
 *
 * The whole catalogue of ONE source is loaded at a time; language scope,
 * category and search are client-side filters. The header's source switcher
 * changes that source — a viewer's own choice, never automatic. When a stream
 * is refused the page walks that channel's other streams from the same source
 * (best quality first) and only then shows the error screen, which offers the
 * other sources that carry the channel as buttons the viewer can tap.
 */
export default function LivePage() {
  const [scope, setScope] = useState('tamil');
  const [category, setCategory] = useState('all'); // all | fav | fixed id
  const [variantIdx, setVariantIdx] = useState(0);
  const [query, setQuery] = useState('');
  // A stream the viewer picked by hand from another source, for this channel.
  const [override, setOverride] = useState(null);
  const isDesktop = useIsDesktop();
  const isAdmin = useAdminSession();
  const { favs, toggleFav } = useFavourites();
  const searchParams = useSearchParams();
  const deepChannelId = searchParams.get('channel');
  const {
    channels, status, error, setReloadKey, load, active, setActive,
    sources, source, sourceLabel, defaultSource, chooseSource,
  } = useLiveCatalogue(deepChannelId || '');
  const listRef = useRef(null);
  const sentinelRef = useRef(null);
  const [visibleCount, setVisibleCount] = useState(GRID_PAGE);
  const deepLinkHandledRef = useRef(null);
  const deepLinkTriedRef = useRef('');

  const favSet = useMemo(() => new Set(favs), [favs]);

  const scoped = useMemo(
    () => (scope === 'tamil' ? channels.filter((group) => group.tamil) : channels),
    [channels, scope],
  );

  const counts = useMemo(() => {
    const result = { all: scoped.length };
    for (const entry of LIVE_CATEGORIES) result[entry.id] = 0;
    for (const group of scoped) for (const id of group.categories || []) result[id] = (result[id] || 0) + 1;
    return result;
  }, [scoped]);

  const filtered = useMemo(() => {
    let list = scoped;
    if (category === 'fav') list = list.filter((group) => favSet.has(group.id));
    else if (category !== 'all') list = list.filter((group) => (group.categories || []).includes(category));
    if (query.trim()) list = list.filter((group) => groupMatches(group, query));
    return list;
  }, [scoped, category, favSet, query]);

  const pick = useCallback((group) => {
    setActive(group || null);
    setVariantIdx(0);
    setOverride(null);
  }, [setActive]);

  const changeSource = useCallback((sourceId) => {
    setOverride(null);
    chooseSource(sourceId);
  }, [chooseSource]);

  // A different view (scope / category / search) starts at the top of its list.
  useEffect(() => {
    setVisibleCount(GRID_PAGE);
    listRef.current?.scrollTo?.({ top: 0 });
  }, [scope, category, query]);

  const shown = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisibleCount((count) => Math.min(filtered.length, count + GRID_PAGE));
      }
    }, { root: listRef.current, rootMargin: '600px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [shown.length, filtered.length]);

  // Homepage live-hero deep link (/live?channel=<channelId>): once the
  // catalogue has loaded, tune the card that owns that stream. A pin on a
  // channel of another source switches to that source first — once.
  useEffect(() => {
    if (!deepChannelId || status !== 'ready') return undefined;
    const target = channels.find((group) => group.variants?.some((variant) => variant.channelId === deepChannelId));
    if (target) {
      if (deepLinkHandledRef.current !== deepChannelId) {
        deepLinkHandledRef.current = deepChannelId;
        pick(target);
      }
      return undefined;
    }
    if (deepLinkTriedRef.current === deepChannelId) return undefined;
    deepLinkTriedRef.current = deepChannelId;
    let alive = true;
    fetch(`/api/live/alternatives?channelId=${encodeURIComponent(deepChannelId)}`, { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        const origin = data?.origin;
        if (!alive || !origin?.sourceId || origin.sourceId === source) return;
        if (sources.some((entry) => entry.id === origin.sourceId)) changeSource(origin.sourceId);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [deepChannelId, status, channels, source, sources, pick, changeSource]);

  // Wrap-around zap inside the currently visible (filtered) list.
  const zap = useCallback((direction) => {
    if (!filtered.length) return;
    const index = filtered.findIndex((group) => group.id === active?.id);
    const next = index < 0 ? 0 : (index + direction + filtered.length) % filtered.length;
    pick(filtered[next]);
  }, [filtered, active, pick]);

  // The rendition ladder: the next stream of the same channel, from the same
  // source. Returns false when there is none, so the player shows its error
  // screen. Another source is never tried on its own.
  const onErrorFallback = useCallback((group, index) => {
    const next = index + 1;
    if (next < (group?.variants?.length || 0)) {
      setVariantIdx(next);
      return true;
    }
    return false;
  }, []);

  // The player's settings panel lists this channel's streams; the page no
  // longer draws a second list under the picture.
  const streamItems = useMemo(() => {
    if (!active) return null;
    // A stream the feed named differently says so ("Star Vijay"); one that
    // carries the card's own name just uses it. Two streams of one feed can
    // still share a name, and then the row says which one it is.
    const items = (active.variants || []).map((variant, index) => ({
      id: variant.channelId,
      label: variant.name || active.name || `Stream ${index + 1}`,
      // Every stream of the card comes from the page's source, so only the
      // hand-picked row needs to say where it comes from.
      hint: '',
      active: !override && index === variantIdx,
    }));
    const seen = new Map();
    for (const item of items) seen.set(item.label, (seen.get(item.label) || 0) + 1);
    items.forEach((item, index) => {
      if (seen.get(item.label) > 1) item.label = `${item.label} · stream ${index + 1}`;
    });
    if (override) items.push({ id: override.channelId, label: 'Picked by hand', hint: override.label, active: true });
    return items;
  }, [active, variantIdx, override]);

  const onPickStream = useCallback((id) => {
    const index = (active?.variants || []).findIndex((variant) => variant.channelId === id);
    if (index < 0) return;
    setOverride(null);
    setVariantIdx(index);
  }, [active]);

  // "Play from <source>" on the error screen: the viewer asked for it.
  const onPickAlternative = useCallback((alternative) => {
    setOverride({
      channelId: alternative.channelId,
      sourceId: alternative.sourceId,
      label: alternative.label,
      name: alternative.name || '',
      format: alternative.format || 'other',
    });
  }, []);

  const onBackToSource = useCallback(() => setOverride(null), []);

  const playerLogical = useMemo(() => {
    if (!active) return null;
    if (!override) return active;
    return {
      ...active,
      variants: [{
        channelId: override.channelId,
        sourceId: override.sourceId,
        sourceLabel: override.label,
        format: override.format,
        name: '',
      }],
    };
  }, [active, override]);

  // The player answers PageUp/PageDown while it has focus. On this page the
  // grid, the rail and the stream chips keep focus after a click, so the same
  // two keys zap from anywhere that is not a text field.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'PageUp' && event.key !== 'PageDown') return;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (!active) return;
      event.preventDefault();
      zap(event.key === 'PageDown' ? 1 : -1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, zap]);

  const liveBrowser = useMemo(() => ({
    items: filtered.map((group) => ({ id: group.id, name: group.name, logo: group.logo || '', catalogs: group.categories || [] })),
    catalogs: LIVE_CATEGORIES.map((entry) => ({ id: entry.id, name: entry.name, icon: entry.icon })),
    category: LIVE_CATEGORIES.some((entry) => entry.id === category) ? category : 'all',
    onCategory: (id) => setCategory(id),
    activeId: active?.id || '',
    onPick: (item) => {
      const group = filtered.find((entry) => entry.id === item.id);
      if (group) pick(group);
    },
  }), [filtered, category, active, pick]);

  const activeTitle = category === 'fav'
    ? '♥ Favorites'
    : category === 'all'
      ? (scope === 'tamil' ? 'Tamil channels' : 'All channels')
      : (LIVE_CATEGORIES.find((entry) => entry.id === category)?.name || 'Channels');

  const resetFilters = () => { setQuery(''); setCategory('all'); setScope('tamil'); };
  const pageSourceLabel = sourceLabel || active?.variants?.[0]?.sourceLabel || 'Live';

  return (
    <main className="flex h-[100dvh] flex-col overflow-hidden bg-[#07070a] text-white">
      <header className="z-30 shrink-0 border-b border-white/10 bg-[#07070a]/90 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4">
          <Link href="/" className="shrink-0 text-[14px] font-black tracking-[0.14em]">JASH VIBES <span className="text-red-600">LIVE</span></Link>
          <div className="ml-1 hidden min-w-0 flex-1 items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-zinc-400 sm:flex sm:max-w-md">
            🔍
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search channels (English or தமிழ்)…" aria-label="Search channels"
              className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-zinc-500" />
          </div>
          <ScopeToggle scope={scope} onScope={setScope} />
          <SourceSelect sources={sources} value={source} defaultSource={defaultSource} onChange={changeSource} />
          <HomeLink className="h-8 w-8 shrink-0 text-sm" />
          {isAdmin ? (
            <Link href="/admin?tab=tv" title="Admin" className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/[0.04] text-sm text-zinc-300 hover:border-red-500/60">⚙</Link>
          ) : null}
        </div>
        <div className="px-3 pb-2 sm:hidden">
          <div className="mb-1.5 flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-zinc-400">
            🔍
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search channels…" aria-label="Search channels"
              className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-zinc-500" />
          </div>
          <CategoryChips active={category} onSelect={setCategory} counts={counts} favCount={favs.length} />
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[196px_minmax(0,1fr)_minmax(340px,440px)] lg:grid-rows-1">
        <aside className="hidden min-h-0 overflow-y-auto border-r border-white/10 p-2.5 [scrollbar-width:none] lg:block [&::-webkit-scrollbar]:hidden">
          <CategoryRail active={category} onSelect={setCategory} counts={counts} favCount={favs.length} />
        </aside>

        {/* Center: the player, with one line about the channel underneath. */}
        <section className="flex min-h-0 min-w-0 flex-col p-3 sm:p-4">
          <div className="min-h-0 flex-1">
            {active ? (
              <LivePlayer
                logical={playerLogical}
                variantIdx={override ? 0 : variantIdx}
                onErrorFallback={onErrorFallback}
                onPrev={() => zap(-1)}
                onNext={() => zap(1)}
                liveBrowser={liveBrowser}
                fill={isDesktop}
                streams={streamItems}
                onPickStream={onPickStream}
                onPickAlternative={onPickAlternative}
                onBackToSource={override ? onBackToSource : null}
              />
            ) : (
              <div className="grid h-full place-items-center rounded-2xl border border-white/10 bg-zinc-950 px-4 text-center text-sm text-zinc-400">
                {status === 'loading' ? 'Loading channels…' : 'Pick a channel to start watching'}
              </div>
            )}
          </div>

          {active ? (
            <div className="mt-2 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-zinc-400">
              <span className="max-w-[14rem] truncate font-bold text-zinc-200">{active.name}</span>
              <span className="truncate">· {override ? `${override.label} · picked by hand` : pageSourceLabel}</span>
              {override ? (
                <button type="button" onClick={onBackToSource} className="rounded-full border border-white/15 px-2.5 py-0.5 text-[10.5px] font-bold text-zinc-200 hover:border-red-500/60">
                  Back to {pageSourceLabel}
                </button>
              ) : null}
              <span className="ml-auto flex items-center gap-2">
                <span className="hidden text-[10.5px] text-zinc-500 xl:inline">PageUp/PageDown changes channel · G opens the guide</span>
                <button
                  type="button"
                  onClick={() => toggleFav(active.id)}
                  aria-pressed={favSet.has(active.id)}
                  title={favSet.has(active.id) ? 'Remove from favorites' : 'Add to favorites'}
                  className={`rounded-full border px-2.5 py-1 text-[10.5px] font-bold transition ${
                    favSet.has(active.id) ? 'border-red-500/70 bg-red-500/15 text-red-200' : 'border-white/10 text-zinc-400 hover:border-white/30 hover:text-white'
                  }`}
                >
                  ♥ {favSet.has(active.id) ? 'Favorited' : 'Favorite'}
                </button>
              </span>
            </div>
          ) : null}
        </section>

        {/* Right panel: the channel grid is the only scroll area. */}
        <aside className="flex min-h-0 flex-col border-t border-white/10 bg-white/[0.025] lg:border-l lg:border-t-0">
          <div className="flex shrink-0 items-center gap-2.5 border-b border-white/10 px-3.5 py-2.5">
            <h3 className="text-[13px] font-black">{activeTitle}</h3>
            <span className="text-[11px] text-zinc-500">{filtered.length}</span>
            <button type="button" onClick={() => setReloadKey((key) => key + 1)}
              className="ml-auto rounded-full border border-white/10 px-2.5 py-1 text-[10.5px] font-bold text-zinc-300 hover:border-red-500/60">↻ Refresh</button>
          </div>

          <div ref={listRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2.5 [scrollbar-width:thin] lg:p-3">
            {status === 'loading' ? <p className="p-6 text-center text-[12.5px] text-zinc-400">Loading channels…</p> : null}
            {status === 'error' ? (
              <div className="m-3 rounded-xl border border-red-500/30 bg-red-950/25 p-3.5 text-[12.5px] text-red-200">
                <p>Couldn’t load live channels{isAdmin && error ? `: ${error}` : '.'}</p>
                <button type="button" onClick={() => load()} className="mt-2 rounded-full bg-white/10 px-3 py-1 font-bold text-white hover:bg-white/20">Retry</button>
              </div>
            ) : null}
            {status === 'ready' && !filtered.length ? (
              <div className="p-6 text-center text-[12.5px] text-zinc-400">
                {channels.length ? (
                  <>
                    <p>No channels match this view.</p>
                    <button type="button" onClick={resetFilters} className="mt-2 rounded-full border border-white/15 px-3 py-1 font-bold text-zinc-200 hover:border-red-500/60">Show all channels</button>
                  </>
                ) : (
                  <>
                    <p>No channels yet{pageSourceLabel !== 'Live' ? ` from “${pageSourceLabel}”` : ''}. In Admin → TV → Sources, press Sync on it.</p>
                    {isAdmin ? <Link href="/admin?tab=tv" className="mt-2 inline-block rounded-full border border-white/15 px-3 py-1 font-bold text-zinc-200 hover:border-red-500/60">Open Admin → TV</Link> : null}
                  </>
                )}
              </div>
            ) : null}
            {status === 'ready' && filtered.length ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-3 xl:grid-cols-4">
                {shown.map((group) => (
                  <ChannelCard key={group.id} group={group} active={active?.id === group.id} onPick={pick} />
                ))}
              </div>
            ) : null}
            {shown.length < filtered.length ? <div ref={sentinelRef} className="h-8" aria-hidden="true" /> : null}
          </div>
        </aside>
      </div>
    </main>
  );
}
