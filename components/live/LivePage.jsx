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
import { CategoryChips, CategoryRail, ChannelCard, HomeLink, ScopeToggle } from './bits/channelBits';

/** Channel cards mounted at once; the rest arrive as the list is scrolled. */
const GRID_PAGE = 120;

/**
 * LivePage — one locked viewport: category rail · player · channel grid.
 *
 * The whole catalogue is loaded once; language scope, category and search are
 * client-side filters. When a stream is refused the page walks that channel's
 * other streams from the same source (best quality first) and only shows an
 * error — with Retry — when every one of them has been tried. It never tries
 * another source.
 */
export default function LivePage() {
  const [scope, setScope] = useState('tamil');
  const [category, setCategory] = useState('all'); // all | fav | fixed id
  const [variantIdx, setVariantIdx] = useState(0);
  const [query, setQuery] = useState('');
  const isDesktop = useIsDesktop();
  const isAdmin = useAdminSession();
  const { favs, toggleFav } = useFavourites();
  const searchParams = useSearchParams();
  const deepChannelId = searchParams.get('channel');
  const { channels, status, error, setReloadKey, load, active, setActive } = useLiveCatalogue(deepChannelId || '');
  const listRef = useRef(null);
  const sentinelRef = useRef(null);
  const [visibleCount, setVisibleCount] = useState(GRID_PAGE);
  const deepLinkHandledRef = useRef(null);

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
  }, [setActive]);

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
  // catalogue has loaded, tune the card that owns that stream.
  useEffect(() => {
    if (!deepChannelId || deepLinkHandledRef.current === deepChannelId) return;
    const target = channels.find((group) => group.variants?.some((variant) => variant.channelId === deepChannelId));
    if (target) {
      deepLinkHandledRef.current = deepChannelId;
      pick(target);
    }
  }, [deepChannelId, channels, pick]);

  // Wrap-around zap inside the currently visible (filtered) list.
  const zap = useCallback((direction) => {
    if (!filtered.length) return;
    const index = filtered.findIndex((group) => group.id === active?.id);
    const next = index < 0 ? 0 : (index + direction + filtered.length) % filtered.length;
    pick(filtered[next]);
  }, [filtered, active, pick]);

  // The rendition ladder: the next stream of the same channel, from the same
  // source. Returns false when there is none, so the player shows its error
  // + Retry. Another source is never tried.
  const onErrorFallback = useCallback((group, index) => {
    const next = index + 1;
    if (next < (group?.variants?.length || 0)) {
      setVariantIdx(next);
      return true;
    }
    return false;
  }, []);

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

        {/* Center: the player, with the stream ladder for this channel underneath. */}
        <section className="flex min-h-0 min-w-0 flex-col p-3 sm:p-4">
          <div className="min-h-0 flex-1">
            {active ? (
              <LivePlayer
                logical={active}
                variantIdx={variantIdx}
                onErrorFallback={onErrorFallback}
                onPrev={() => zap(-1)}
                onNext={() => zap(1)}
                liveBrowser={liveBrowser}
                fill={isDesktop}
              />
            ) : (
              <div className="grid h-full place-items-center rounded-2xl border border-white/10 bg-zinc-950 px-4 text-center text-sm text-zinc-400">
                {status === 'loading' ? 'Loading channels…' : 'Pick a channel to start watching'}
              </div>
            )}
          </div>

          {active ? (
            <div className="mt-2.5 shrink-0 rounded-2xl border border-white/10 bg-white/[0.045] p-2.5 sm:p-3">
              <div className="flex items-center gap-2">
                <p className="text-[9.5px] font-extrabold uppercase tracking-[0.16em] text-zinc-500">
                  {(active.variants || []).length > 1 ? 'Streams for this channel · tried in this order' : 'Stream source'}
                </p>
                <button
                  type="button"
                  onClick={() => toggleFav(active.id)}
                  aria-pressed={favSet.has(active.id)}
                  title={favSet.has(active.id) ? 'Remove from favorites' : 'Add to favorites'}
                  className={`ml-auto rounded-full border px-2.5 py-1 text-[10.5px] font-bold transition ${
                    favSet.has(active.id) ? 'border-red-500/70 bg-red-500/15 text-red-200' : 'border-white/10 text-zinc-400 hover:border-white/30 hover:text-white'
                  }`}
                >
                  ♥ {favSet.has(active.id) ? 'Favorited' : 'Favorite'}
                </button>
              </div>
              {(active.variants || []).length > 1 ? (
                <div className="mt-1.5 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:thin]">
                  {active.variants.map((variant, index) => (
                    <button
                      key={variant.channelId}
                      type="button"
                      onClick={() => setVariantIdx(index)}
                      title={`Play from ${variant.sourceLabel || variant.sourceId}${variant.name ? ` · ${variant.name}` : ''}`}
                      className={`flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[11.5px] font-bold transition ${
                        index === variantIdx
                          ? 'border-red-500/70 bg-red-500/15 text-white'
                          : 'border-white/10 bg-black/30 text-zinc-400 hover:border-white/30 hover:text-white'
                      }`}
                    >
                      <span className={`h-2 w-2 rounded-full ${index === variantIdx ? 'bg-red-400 shadow-[0_0_8px_rgba(255,59,77,.9)]' : 'bg-zinc-600'}`} />
                      {variant.sourceLabel || variant.sourceId}
                      {variant.name ? <span className="font-normal text-zinc-500">· {variant.name}</span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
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
                    <p>No channels yet. Add a source and sync it in Admin → TV → Sources.</p>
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
