'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { LIVE_CATEGORIES } from '@/lib/live/categories';
import { readJson } from '@/lib/apiRead';
import { readSessionCache, writeSessionCache } from '@/lib/clientCache';
import { groupMatches } from '@/lib/live/catalogue';
import { channelProgrammes, currentProgramme } from '@/lib/live/guide';
import LivePlayer from './Player';
import EmptyState from '@/components/EmptyState';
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
  const [guide, setGuide] = useState({ programmes: [], channels: [] });
  const [clock, setClock] = useState(0);
  useEffect(() => {
    let alive = true, timer, etag = '';
    const controller = new AbortController();
    const loadGuide = async () => {
      try {
        const response = await fetch('/api/live/guide', { cache: 'no-store', signal: controller.signal, background: true, headers: etag ? { 'If-None-Match': etag } : {} });
        if (response.status === 304) { if (alive) timer = setTimeout(loadGuide, 5 * 60 * 1000); return; }
        if (!response.ok) throw new Error('Guide unavailable');
        etag = response.headers.get('etag') || '';
        const data = await response.json();
        if (!alive) return;
        if (!data.loading) {
          const next = { programmes: data.programmes || [], channels: data.channels || [] };
          setGuide(next); writeSessionCache('jash:live:guide', next, { large: true });
        }
        timer = setTimeout(loadGuide, data.loading ? Math.max(5000, data.retryInMs || 0) : 5 * 60 * 1000);
      } catch {
        // Keep the last good schedule during transient network failures.
        if (alive) timer = setTimeout(loadGuide, 60000);
      }
    };
    const savedGuide = readSessionCache('jash:live:guide', 30 * 60 * 1000);
    if (savedGuide?.programmes && savedGuide?.channels) setGuide(savedGuide);
    setClock(Date.now()); loadGuide();
    const clockTimer = setInterval(() => setClock(Date.now()), 60000);
    return () => { alive = false; controller.abort(); clearTimeout(timer); clearInterval(clockTimer); };
  }, []);
  const guideIds = (group) => {
    const jio = group?.sourceId?.startsWith('jio-');
    const ids = (group?.variants || []).map(v => v.tvgId).filter(Boolean)
      .flatMap(id => /^\d+$/.test(id) ? (jio ? [id, `jtv${id}`] : []) : [id]);
    return [group?.id, ...ids];
  };
  const programmeFor = (group) => currentProgramme(guide.programmes, guideIds(group), clock, [group?.name, group?.altName], guide.channels);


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
  const schedule = active ? channelProgrammes(guide.programmes, guideIds(active), clock, [active.name, active.altName], guide.channels).slice(0, 4) : [];
  const timeLabel = (time) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dayLabel = (time) => new Date(time).toDateString() === new Date(clock).toDateString() ? '' : `${new Date(time).toLocaleDateString([], { weekday: 'short' })} `;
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

  useEffect(() => {
    const search = (event) => {
      event.detail.results = channels.filter((group) => groupMatches(group, event.detail.query)).slice(0, 30)
        .map((group) => ({ id: group.id, title: group.name, posterUrl: group.logo || '' }));
    };
    const select = (event) => {
      const group = channels.find((entry) => entry.id === event.detail);
      if (group) { setScope('all'); setCategory('all'); setQuery(''); pick(group); }
    };
    window.addEventListener('jv:palette-live-search', search);
    window.addEventListener('jv:palette-live-pick', select);
    return () => { window.removeEventListener('jv:palette-live-search', search); window.removeEventListener('jv:palette-live-pick', select); };
  }, [channels, pick]);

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
      // `readJson`, not `.json()`: a gateway page here used to reject the promise
      // with a parser complaint. The `.catch` below already treats it as "no
      // alternative", which is the right outcome — it just must not be a JSON error.
      .then((res) => readJson(res))
      .then(({ data }) => {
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
      {/* The glass bar: the same recipe as the /watch deck (translucent, blurred, a hairline of
          frost) so the page and its player read as one design. The search is the one field that
          must exist on every width — it used to be a second, phone-only copy below the bar. */}
      <header className="jlv-bar jv-ambient-header z-30 shrink-0">{active?.logo ? <div aria-hidden="true" className="jv-header-halo" style={{ backgroundImage: `url("${active.logo}")` }} /> : null}
        <div className="jlv-bar-row flex flex-wrap items-center gap-2 px-3 py-2 sm:gap-3 sm:px-4">
          <Link href="/" className="jlv-brand shrink-0">JASH VIBES <span>LIVE</span></Link>
          {/* Phones read this bar in three rows — brand, the search field at full width, then the
              scope and the source side by side. Desktops read it in one: brand, search, scope,
              source, then the home and admin roundels at the far right. */}
          <div className="order-2 flex min-w-0 basis-full flex-wrap items-center gap-1.5 sm:order-3 sm:basis-auto sm:shrink-0 sm:flex-nowrap">
            <ScopeToggle scope={scope} onScope={setScope} />
            <SourceSelect sources={sources} value={source} defaultSource={defaultSource} onChange={changeSource} />
          </div>
          <label className="jlv-search order-1 min-w-0 basis-full sm:order-2 sm:max-w-md sm:flex-1 sm:basis-auto">
            <span aria-hidden="true">🔍</span>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search channels (English or தமிழ்)…" aria-label="Search channels" />
            {query ? (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear the channel search" className="jlv-search-clear">×</button>
            ) : null}
          </label>
          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:order-4">
            <HomeLink className="h-9 w-9 text-sm" />
            {isAdmin ? (
              <Link href="/admin?tab=tv" title="Admin" aria-label="Admin" className="jlv-icon">⚙</Link>
            ) : null}
          </div>
        </div>
        <div className="px-3 pb-2 sm:hidden">
          <CategoryChips active={category} onSelect={setCategory} counts={counts} favCount={favs.length} />
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[196px_minmax(0,1fr)_minmax(340px,440px)] lg:grid-rows-1">
        <aside className="hidden min-h-0 overflow-y-auto border-r border-white/10 p-2.5 [scrollbar-width:none] lg:block [&::-webkit-scrollbar]:hidden">
          <CategoryRail active={category} onSelect={setCategory} counts={counts} favCount={favs.length} />
        </aside>

        {/* Center: the player, with one line about the channel underneath. */}
        <section className="jlv-stage flex min-h-0 min-w-0 flex-col p-3 sm:p-4">
          <div className="jlv-art min-h-0 flex-1">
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
              <div className="jlv-idle">
                <span aria-hidden="true">📺</span>
                <p>{status === 'loading' ? 'Loading channels…' : 'Pick a channel to start watching'}</p>
                {status === 'loading' ? <span className="jlv-skeleton mx-auto !h-1 !w-24" /> : null}
              </div>
            )}
          </div>

          {active ? (
            <section className="jlv-schedule" aria-label={`${active.name} programme schedule`}>
              <h3>On {active.name}</h3>
              {schedule.length ? <div className="jlv-schedule-grid">{schedule.map((programme, index) => {
                const isNow = programme.start <= clock && clock < programme.end;
                return <article className={`jlv-schedule-card${isNow ? ' is-current' : ''}`} key={`${programme.channelId}-${programme.start}-${index}`}>
                  <span>{isNow ? 'On now' : 'Upcoming'} · {dayLabel(programme.start)}{timeLabel(programme.start)} – {timeLabel(programme.end)}</span>
                  <strong>{programme.title}</strong>
                  {isNow ? <span className="jlv-program-progress" role="progressbar" aria-label={`${programme.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.max(0, Math.min(100, (clock - programme.start) / (programme.end - programme.start) * 100)))}><span style={{ width: `${Math.max(0, Math.min(100, (clock - programme.start) / (programme.end - programme.start) * 100))}%` }} /></span> : null}
                </article>;
              })}</div> : <p className="jlv-schedule-empty">Programme information unavailable for this channel.</p>}
            </section>
          ) : null}

          {active ? (
            <div className="jlv-nowline">
              <span className="jlv-now-name" title={active.name}>{active.name}</span>
              <span className="jlv-now-source">· {override ? `${override.label} · picked by hand` : pageSourceLabel}{programmeFor(active) ? ` · ${programmeFor(active).title}` : ' · Programme information unavailable'}</span>
              {override ? (
                <button type="button" onClick={onBackToSource} className="jlv-pill">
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
                  className={`jlv-pill ${favSet.has(active.id) ? 'is-on' : ''}`}
                >
                  ♥ {favSet.has(active.id) ? 'Favorited' : 'Favorite'}
                </button>
              </span>
            </div>
          ) : null}
        </section>

        {/* Right panel: the channel grid is the only scroll area. */}
        <aside className="jlv-guide flex min-h-0 flex-col">
          <div className="jlv-guide-head">
            <h3>{activeTitle}</h3>
            <span>{filtered.length}</span>
            <button type="button" onClick={() => setReloadKey((key) => key + 1)} className="jlv-pill ml-auto">↻ Refresh</button>
          </div>

          <div ref={listRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2.5 [scrollbar-width:thin] lg:p-3">
            {status === 'ready' && !query.trim() && category === 'all' && channels.length ? <>
              {favs.length ? <section className="jlv-featured" aria-label="Favourite channels"><h4>Your favourites</h4><div className="jlv-featured-row">{channels.filter(group => favSet.has(group.id)).slice(0, 6).map(group => <button type="button" key={group.id} onClick={() => pick(group)} aria-pressed={active?.id === group.id}>{group.logo ? <img src={group.logo} alt="" loading="lazy" /> : <span aria-hidden="true">📺</span>}<strong>{group.name}</strong><small>{programmeFor(group)?.title || 'Programme information unavailable'}</small></button>)}</div></section> : null}
            </> : null}
            {status === 'loading' ? (
              <div className="jlv-skeletons" aria-label="Loading channels">
                {Array.from({ length: 9 }).map((_, index) => <span key={index} className="jlv-skeleton" />)}
              </div>
            ) : null}
            {status === 'error' ? (
              <EmptyState title="Couldn’t load live channels" message={isAdmin && error ? error : 'Please try again.'} errorRef="live-catalogue" action={{ label: 'Retry', onClick: () => load() }} />
            ) : null}
            {status === 'ready' && !filtered.length ? (
              <EmptyState title={channels.length ? 'No channels match this view' : 'No channels available'} message={channels.length ? 'Try another search or filter.' : 'This source has no channels yet.'} action={channels.length ? { label: 'Show all channels', onClick: resetFilters } : isAdmin ? { label: 'Open Admin TV', href: '/admin?tab=tv' } : { label: 'Refresh', onClick: () => load() }} />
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
