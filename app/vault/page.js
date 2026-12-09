'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Icon from '@/components/Icons';
import EmptyState from '@/components/EmptyState';
import { VaultTile, SkeletonGrid } from '@/components/vault/VaultCards';
import { readSessionCache, restoreScroll, saveScroll, writeSessionCache } from '@/lib/clientCache';
import { takeWarm } from '@/lib/sectionWarm';
import { noteReady } from '@/lib/loadProgress';
import { readApi, isAbort } from '@/lib/apiRead';
import { watchHref } from '@/lib/watch/policy';
import { navigateWithPoster } from '@/lib/posterTransition';
import { VAULT_TABS, vaultCategory, sourceOrderFirst, latestVaultFirst, vaultSearchMatch } from '@/lib/vaultBrowse';
import { hasVaultQuality } from '@/lib/vaultSummary';
import { useReveal } from '@/lib/useReveal';
import './vault-lens.css';

const CACHE_KEY = 'jash:vault:summary:v5', CACHE_TTL = 30 * 60 * 1000, STEP = 60;
const useRestoreEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
const EMPTY = { qualities: [], era: '', rating: '', language: '', sources: '', letter: '' };
const ERAS = ['2020s', '2010s', '2000s', '1990s', '1980s', 'Earlier'];
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('');
function eraOf(year) { return year >= 2020 ? '2020s' : year >= 2010 ? '2010s' : year >= 2000 ? '2000s' : year >= 1990 ? '1990s' : year >= 1980 ? '1980s' : year > 0 ? 'Earlier' : ''; }
function sourceBucket(count) { return count <= 1 ? '1' : count === 2 ? '2' : count <= 4 ? '3–4' : '5+'; }
function matches(item, filters, query, skip = '') {
  if (!vaultSearchMatch(item, query)) return false;
  if (skip !== 'quality' && filters.qualities.length && !filters.qualities.some((q) => hasVaultQuality(item, q))) return false;
  if (skip !== 'year' && filters.era && eraOf(item.year) !== filters.era) return false;
  if (skip !== 'rating' && filters.rating && (filters.rating === 'unrated' ? item.rating > 0 : Number(item.rating) < Number(filters.rating))) return false;
  if (skip !== 'language' && filters.language && (item.language || 'unknown') !== filters.language) return false;
  if (skip !== 'sources' && filters.sources && sourceBucket(item.embedCount) !== filters.sources) return false;
  if (skip !== 'letter' && filters.letter && item.letter !== filters.letter) return false;
  return true;
}
export default function VaultPage() {
  const [data, setData] = useState(null), [status, setStatus] = useState('loading'), [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false), [tab, setTab] = useState('all');
  const [query, setQuery] = useState(''), [sort, setSort] = useState('source'), [dense, setDense] = useState(false);
  const [filters, setFilters] = useState(EMPTY), [visible, setVisible] = useState(STEP);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersMenu = useRef(null), filtersButton = useRef(null);
  useEffect(() => {
    if (!filtersOpen) return undefined;
    const outside = (event) => { if (!filtersMenu.current?.contains(event.target)) setFiltersOpen(false); };
    const escape = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setFiltersOpen(false); filtersButton.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true); };
  }, [filtersOpen]);
  const request = useRef(null), sentinel = useRef(null), handled = useRef(false), content = useRef(null);
  const router = useRouter();
  useEffect(() => {
    const filter = (event) => { if (event.detail?.scope === 'vault') setQuery(event.detail.query); };
    window.addEventListener('jv:palette-filter', filter);
    return () => window.removeEventListener('jv:palette-filter', filter);
  }, []);
  const [restored, setRestored] = useState(false);
  const ready = useRef(false), firstReset = useRef(true);
  const play = useCallback((item, image) => navigateWithPoster(router, watchHref(item, 'vault'), image), [router]);
  const load = useCallback(async (force = false) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setRefreshing(force); setError('');
    try {
      const url = `/api/vault?view=summary${force ? '&force=1' : ''}`;
      // With a restored cache this is a revalidation, not the page arriving: it runs in the
      // background and sends the stored ETag, so an unchanged catalogue costs one bodyless
      // 304 instead of megabytes. Without one it is the page's own first load (or a response
      // the link warmed before the click).
      const cached = force ? null : readSessionCache(CACHE_KEY, CACHE_TTL);
      const response = cached
        ? await fetch(url, { signal: controller.signal, background: true, headers: cached.etag ? { 'If-None-Match': cached.etag } : undefined })
        : await (force ? fetch(url, { signal: controller.signal }) : (takeWarm(url) || fetch(url, { signal: controller.signal })));
      if (response.status === 304) { setStatus('ready'); return; }
      /* The catalogue is megabytes; a slow or interrupted transfer lands on a gateway
       * page, not on JSON, and `response.json()` used to throw `Unexpected token '<'`
       * straight into this page's error banner. `readApi` names what happened instead
       * and keeps the API's own message when there is one. */
      const payload = await readApi(response, { what: 'The Vault catalogue' });
      if (!Array.isArray(payload.movies)) throw new Error(payload.error || 'The Vault catalogue came back without a list of titles.');
      if (controller.signal.aborted) return;
      /* The page has been showing `movies` — memoised on the object identity of `data` — so
       * handing this new array straight to `setData` did not rebuild them. The restore from
       * sessionStorage runs first and lands the same object in `data`, React bails out of the
       * re-render, and everything downstream keeps the cached catalogue until some unrelated
       * state changes. Remapping `movies` gives this payload its own identity, so the fresh
       * catalogue is the one the grid, the counts and the filters are computed from. */
      setData({ ...payload, movies: payload.movies.slice() }); setStatus('ready');
      /* `large`: the catalogue is megabytes, and serializing it here would stall the
       * main thread right as the grid paints. */
      writeSessionCache(CACHE_KEY, { ...payload, etag: response.headers.get('etag') || '' }, { large: true });
      noteReady();
    } catch (err) { if (!controller.signal.aborted && !isAbort(err)) { setError(err.message); setStatus((previous) => previous === 'ready' ? previous : 'error'); } }
    finally { if (!controller.signal.aborted) setRefreshing(false); }
  }, []);
  // Before the first paint: this session's catalogue and browsing state, so a switch into the
  // Vault shows its grid rather than a skeleton. On the server there is nothing to restore.
  useRestoreEffect(() => {
    const cached = readSessionCache(CACHE_KEY, CACHE_TTL);
    if (Array.isArray(cached?.movies)) { setData(cached); setStatus('ready'); noteReady(); }
    const prefs = readSessionCache(CACHE_KEY + ':prefs');
    if (prefs) {
      if (prefs.tab === 'all' || VAULT_TABS.some(t => t.id === prefs.tab)) setTab(prefs.tab);
      setQuery(prefs.query || ''); setSort(prefs.sort || 'source'); setDense(!!prefs.dense);
      setFilters({ ...EMPTY, ...prefs.filters, qualities: Array.isArray(prefs.filters?.qualities) ? prefs.filters.qualities : [] });
      setVisible(Math.max(STEP, Number(prefs.visible) || STEP));
    }
    setRestored(true);
  }, []);
  useEffect(() => {
    load(new URLSearchParams(window.location.search).has('force'));
    return () => { request.current?.abort(); saveScroll(CACHE_KEY); };
  }, [load]);
  useEffect(() => {
    if (handled.current || !data?.movies) return;
    handled.current = true; const id = new URLSearchParams(window.location.search).get('play');
    const item = id && data.movies.find((movie) => movie.id === id);
    if (item) router.replace(watchHref(item, 'vault'));
  }, [data, router]);
  const movies = data?.movies || [];
  const tabCounts = useMemo(() => movies.reduce((acc, movie) => { const key = vaultCategory(movie); acc[key] = (acc[key] || 0) + 1; return acc; }, {}), [movies]);
  const collection = useMemo(() => tab === 'all' ? movies : movies.filter((movie) => vaultCategory(movie) === tab), [movies, tab]);
  const needle = useDeferredValue(query.trim().toLowerCase());
  /*
   * `results` is the whole filtered list — the count under the heading, "show more" and the
   * empty state all read it — but only `visible` of them are ever rendered. Sorting all of
   * them was the hot spot on every tab switch: 5,257 Dubbed Movies ordered to display 60,
   * measured at ~274 ms with roughly 44 ms inside the comparator alone (`sourceOrderFirst`
   * validates and date-parses both rows on every comparison). `sorted` orders once per
   * filter/sort change and the grid takes from its head, so the ordering and the render are
   * no longer two separate passes over the same thousands of rows.
   */
  const results = useMemo(() => collection.filter((movie) => matches(movie, filters, needle)), [collection, filters, needle]);
  const sorted = useMemo(() => {
    const list = results.slice();
    if (sort === 'source') list.sort(sourceOrderFirst);
    else if (sort === 'latest') list.sort(latestVaultFirst);
    else if (sort === 'added') list.sort((a, b) => (Date.parse(b.addedAt) || 0) - (Date.parse(a.addedAt) || 0));
    else if (sort === 'year') list.sort((a, b) => b.year - a.year);
    else if (sort === 'rating') list.sort((a, b) => b.rating - a.rating);
    else if (sort === 'sources') list.sort((a, b) => b.embedCount - a.embedCount);
    else list.sort((a, b) => a.title.localeCompare(b.title));
    return list;
  }, [results, sort]);
  useEffect(() => {
    if (!restored) return;
    if (firstReset.current) { firstReset.current = false; return; }
    setVisible(STEP);
  }, [tab, filters, query, sort, restored]);
  useEffect(() => {
    if (status === 'ready' && !ready.current) { ready.current = true; restoreScroll(CACHE_KEY); }
  }, [status]);
  useEffect(() => {
    if (restored) writeSessionCache(CACHE_KEY + ':prefs', { tab, query, sort, dense, filters, visible });
  }, [tab, query, sort, dense, filters, visible, restored]);
  useEffect(() => {
    if (!sentinel.current) return;
    const observer = new IntersectionObserver((entries) => { if (entries[0]?.isIntersecting) setVisible((v) => Math.min(v + STEP, results.length)); }, { rootMargin: '700px' });
    observer.observe(sentinel.current); return () => observer.disconnect();
  }, [results.length, visible]);
  const reveal = useReveal(`${tab}|${sort}|${query}|${JSON.stringify(filters)}|${visible}`);
  const patch = (value) => setFilters((old) => ({ ...old, ...value }));
  const counts = useMemo(() => {
    const result = {};
    const dimensions = ['quality', 'year', 'rating', 'language', 'sources', 'letter'];
    for (const dimension of dimensions) {
      const values = dimension === 'quality' ? ['1080p', '720p', 'HD', '360p'] : dimension === 'year' ? ERAS : dimension === 'rating' ? ['5','6','7','8','unrated'] : dimension === 'sources' ? ['1','2','3–4','5+'] : dimension === 'letter' ? ALPHABET : [...(data?.facets?.languages || []).map(l => l.code), 'unknown'];
      const eligible = collection.filter(movie => matches(movie, filters, needle, dimension));
      result[dimension] = Object.fromEntries(values.map(value => [value, eligible.filter(movie => dimension === 'quality' ? hasVaultQuality(movie, value) : dimension === 'year' ? eraOf(movie.year) === value : dimension === 'rating' ? value === 'unrated' ? !movie.rating : Number(movie.rating) >= Number(value) : dimension === 'sources' ? sourceBucket(movie.embedCount) === value : dimension === 'language' ? (movie.language || 'unknown') === value : movie.letter === value).length]));
    }
    return result;
  }, [collection, filters, needle, data?.facets]);
  const count = (dimension, value) => counts[dimension]?.[value] || 0;
  const selected = VAULT_TABS.find((item) => item.id === tab);
  const activeCount = filters.qualities.length + ['era', 'rating', 'language', 'sources', 'letter'].filter(key => filters[key]).length + Number(sort !== 'source') + Number(dense);
  const resetControls = () => { setFilters(EMPTY); setSort('source'); setDense(false); };
  return <main className="jv-vault-page jv-rail-shift vl-page">
    <section className="vl-content" ref={content}>
      <header className="vl-header jv-ambient-header">{movies[0]?.poster ? <div aria-hidden="true" className="jv-header-halo" style={{ backgroundImage: `url("${movies[0].poster}")` }} /> : null}<div><h1 className="vl-wordmark" aria-label="MoViE VaULT"><span className="vl-wordmark-movie">MoViE</span>{' '}<span className="vl-wordmark-vault">VaULT</span></h1></div><div className="vl-header-actions"><Link href="/classics" className="vl-refresh vl-retro"><Icon name="film" className="h-4 w-4"/>ReTro</Link><button type="button" className="vl-refresh vl-refresh-icon" disabled={refreshing} onClick={() => load(true)} aria-label={refreshing ? 'Refreshing Vault' : 'Refresh Vault'} title={refreshing ? 'Refreshing…' : 'Refresh Vault'} aria-busy={refreshing}><Icon name="refresh" className={`h-4 w-4${refreshing ? ' vl-refresh-spinning' : ''}`}/></button></div></header>
      <label className="vl-search"><Icon name="search" className="h-5 w-5"/><span className="sr-only">Search titles or year</span><input type="search" placeholder="Search titles or year…" value={query} onChange={(event) => setQuery(event.target.value)}/>{query ? <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>×</button> : null}</label>
      <div className="vl-filter-toolbar">
        <div className="vl-filter-group" ref={filtersMenu}>
        <button ref={filtersButton} type="button" className="vl-filter-trigger" aria-expanded={filtersOpen} aria-controls="vault-filter-menu" onClick={() => setFiltersOpen(value => !value)}>
          <span aria-hidden="true">☰</span><span>Filters &amp; sort</span>{activeCount ? <span className="vl-filter-count" aria-label={`${activeCount} active settings`}>{activeCount}</span> : null}<span className="vl-filter-caret" aria-hidden="true">{filtersOpen ? '▴' : '▾'}</span>
        </button>
        {filtersOpen ? <div id="vault-filter-menu" className="vl-filter-menu" role="region" aria-label="Vault filters and sorting">
          <div className="vl-filter-menu-head"><div><strong>Refine your Vault</strong><p>Changes apply instantly</p></div><button type="button" onClick={resetControls} disabled={!activeCount}>Reset all</button></div>
          <div className="vl-filter-fields">
            <label>Sort by<select value={sort} onChange={e => setSort(e.target.value)}><option value="source">MoviesDa order</option><option value="latest">Latest updates</option><option value="added">Recently added</option><option value="year">Release year</option><option value="rating">Top rated</option><option value="az">A–Z</option><option value="sources">Most sources</option></select></label>
            <fieldset className="vl-filter-quality"><legend>Quality <span>Choose any</span></legend><div>{['1080p', '720p', 'HD', '360p'].map(value => { const active = filters.qualities.includes(value), total = count('quality', value); return <label key={value}><input type="checkbox" checked={active} disabled={!active && !total} onChange={() => patch({ qualities: active ? filters.qualities.filter(item => item !== value) : [...filters.qualities, value] })}/><span>{value} <small>({total})</small></span></label>; })}</div></fieldset>
            <label>Release era<select value={filters.era} onChange={e => patch({ era: e.target.value })}><option value="">Any year</option>{ERAS.map(value => <option key={value} value={value} disabled={!count('year', value) && filters.era !== value}>{value} ({count('year', value)})</option>)}</select></label>
            <label>Minimum rating<select value={filters.rating} onChange={e => patch({ rating: e.target.value })}><option value="">Any rating</option>{['5','6','7','8','unrated'].map(value => <option key={value} value={value} disabled={!count('rating', value) && filters.rating !== value}>{value === 'unrated' ? 'Unrated' : `${value}+ stars`} ({count('rating', value)})</option>)}</select></label>
            <label>Language<select value={filters.language} onChange={e => patch({ language: e.target.value })}><option value="">Any language</option>{(data?.facets?.languages || []).map(item => <option key={item.code} value={item.code} disabled={!count('language', item.code) && filters.language !== item.code}>{item.label} ({count('language', item.code)})</option>)}<option value="unknown" disabled={!count('language', 'unknown') && filters.language !== 'unknown'}>Unknown ({count('language', 'unknown')})</option></select></label>
            <label>Source count<select value={filters.sources} onChange={e => patch({ sources: e.target.value })}><option value="">Any number</option>{['1', '2', '3–4', '5+'].map(value => <option key={value} value={value} disabled={!count('sources', value) && filters.sources !== value}>{value} sources ({count('sources', value)})</option>)}</select></label>
            <label>Title starts with<select value={filters.letter} onChange={e => patch({ letter: e.target.value })}><option value="">Any letter</option>{ALPHABET.map(value => <option key={value} value={value} disabled={!count('letter', value) && filters.letter !== value}>{value} ({count('letter', value)})</option>)}</select></label>
            <label>Grid density<select value={dense ? 'dense' : 'cozy'} onChange={e => setDense(e.target.value === 'dense')}><option value="cozy">Cozy</option><option value="dense">Dense</option></select></label>
          </div>
          <div className="vl-filter-menu-foot"><span aria-live="polite">{results.length} matching titles</span><button type="button" onClick={() => { setFiltersOpen(false); filtersButton.current?.focus(); }}>Done</button></div>
        </div> : null}
        </div>
        <label className="vl-category-control">
          <span>Category</span>
          <select value={tab} onChange={e => setTab(e.target.value)} aria-label="Vault category">
            <option value="all">All titles ({movies.length})</option>
            {VAULT_TABS.map(item => <option key={item.id} value={item.id}>{item.label} ({tabCounts[item.id] || 0})</option>)}
          </select>
        </label>
      </div>
      <div className="vl-results-head"><h2>{query.trim() ? 'Search Vault' : selected?.label || 'All titles'}</h2><span>{results.length} titles · {sort === 'latest' ? 'Latest catalogue updates' : 'Filtered catalogue'}</span></div>
      {error ? <EmptyState title="Vault unavailable" message={error} errorRef="vault-catalogue" action={{ label: 'Retry', onClick: () => load(true) }} /> : null}
      {status === 'loading' ? <SkeletonGrid/> : null}
      {status === 'ready' && !results.length ? <EmptyState title="No matching titles" message="Try another category or clear your search and filters." action={{ label: 'Clear search and filters', onClick: () => { setFilters(EMPTY); setQuery(''); setTab('all'); } }} /> : null}
      {status === 'ready' ? <div className={`vl-grid ${dense ? 'is-dense' : ''}`} ref={reveal}>{sorted.slice(0, visible).map((movie, index) => <VaultTile key={movie.id} movie={movie} index={index} onPlay={play}/>)}</div> : null}
      {visible < results.length ? <div className="vl-more" ref={sentinel}><button type="button" onClick={() => setVisible((v) => v + STEP)}>Show more titles</button></div> : null}
    </section>
    {/* AuthGate supplies the shared MobileDock on /vault; do not mount a duplicate. */}
  </main>;
}
