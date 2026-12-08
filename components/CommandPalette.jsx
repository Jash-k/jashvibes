'use client';
import { watchHref } from '@/lib/watch/policy';


import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';
import { tmdbImageSrcSet } from '@/lib/tmdbPoster';
import Icon from '@/components/Icons';

export default function CommandPalette({ open, onClose }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [status, setStatus] = useState('idle');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);
  const dialogRef = useRef(null);
  const router = useRouter();
  const pathname = usePathname();
  const scope = pathname.startsWith('/vault') ? 'vault' : pathname.startsWith('/live') ? 'live' : pathname.startsWith('/music') ? 'music' : 'home';
  const labels = { home: 'Search titles', vault: 'Filter Vault titles', live: 'Jump to a channel', music: 'Find music tracks' };

  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onClose ? onClose(!open) : null;
      }
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
        e.preventDefault();
        onClose ? onClose(true) : null;
      }
      if (e.key === 'Escape' && open) {
        onClose(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) { setQuery(''); setResults([]); return undefined; }
    const previous = document.activeElement;
    const timer = setTimeout(() => inputRef.current?.focus(), 50);
    const trap = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(false); return; }
      if (event.key !== 'Tab') return;
      const nodes = [...(dialogRef.current?.querySelectorAll('input,button,a[href]') || [])].filter(node => !node.disabled && node.getClientRects().length);
      if (!nodes.length) return;
      if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1).focus(); }
      else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
    };
    document.addEventListener('keydown', trap, true);
    return () => { clearTimeout(timer); document.removeEventListener('keydown', trap, true); previous?.focus?.(); };
  }, [open, onClose]);

  useEffect(() => {
    const trimmed = query.trim();
    if (scope !== 'home') {
      if (scope === 'live' && trimmed) {
        const detail = { query: trimmed, results: [] };
        window.dispatchEvent(new CustomEvent('jv:palette-live-search', { detail }));
        setResults(detail.results);
        setStatus('ready');
        setSelectedIndex(0);
      } else { setResults([]); setStatus('idle'); }
      return;
    }
    if (!trimmed) {
      setResults([]);
      setStatus('idle');
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        setStatus('loading');
        const response = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
          cache: 'no-store',
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'Search failed');
        setResults(data.results || []);
        setStatus('ready');
        setSelectedIndex(0);
      } catch (err) {
        if (err.name === 'AbortError') return;
        setResults([]);
        setStatus('error');
      }
    }, 180);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, scope]);


  function openResult(item) {
    if (scope === 'live') window.dispatchEvent(new CustomEvent('jv:palette-live-pick', { detail: item.id }));
    else router.push(watchHref(item, 'home'));
  }
  function applySectionSearch() {
    if (!query.trim()) return;
    window.dispatchEvent(new CustomEvent('jv:palette-filter', { detail: { scope, query: query.trim() } }));
    onClose(false);
  }

  const handleKeyDownList = (e) => {
    if ((scope === 'vault' || scope === 'music') && e.key === 'Enter') { e.preventDefault(); applySectionSearch(); return; }
    if (!results.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + results.length) % results.length);
    } else if (e.key === 'Enter') {
      const selected = results[selectedIndex];
      if (selected) {
        onClose(false);
        openResult(selected);
      }
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[200] flex items-start justify-center bg-black/80 p-3 pt-12 backdrop-blur-md sm:p-6 sm:pt-20"
      onClick={() => onClose(false)}
      // The palette is a modal search: assistive tech has to be told it opened, and that it is
      // the thing in front of the page it covers.
      role="dialog"
      ref={dialogRef}
      aria-modal="true"
      aria-label={labels[scope]}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-3xl border border-white/15 bg-zinc-950/95 shadow-[0_25px_70px_rgba(0,0,0,0.85)] backdrop-blur-2xl transition-all"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3.5 sm:px-6">
          <span className="text-lg text-zinc-400">⌕</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDownList}
            placeholder={labels[scope] + '…'}
            aria-label={labels[scope]}
            className="w-full bg-transparent text-sm font-semibold text-white placeholder-zinc-500 outline-none sm:text-base"
          />
          <kbd className="hidden rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[10px] font-bold text-zinc-400 sm:inline-block">
            ESC
          </kbd>
        </div>

        <div className="max-h-[min(65vh,28rem)] overflow-y-auto p-2">
          {scope !== 'home' && !query.trim() ? (
            <p className="p-6 text-sm text-zinc-400">{labels[scope]}. {scope === 'live' ? 'Search the current channel source.' : 'Press Enter to see results in this section.'}</p>
          ) : (scope === 'vault' || scope === 'music') ? (
            <button type="button" onClick={applySectionSearch} className="w-full rounded-xl p-4 text-left text-sm text-white hover:bg-white/10">{scope === 'vault' ? 'Filter Vault' : 'Find tracks'} for “{query}” ↵</button>
          ) : !query.trim() ? (
            <div className="p-4 sm:p-6">
              <p className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500">Quick Navigation</p>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Link
                  href="/admin"
                  onClick={() => onClose(false)}
                  className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] p-3 transition hover:border-amber-500/50 hover:bg-amber-500/10"
                >
                  <span className="grid h-8 w-8 place-items-center rounded-xl bg-amber-500/20 text-amber-400">⚙</span>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-white">Admin</p>
                    <p className="truncate text-[10px] text-zinc-500">Control room</p>
                  </div>
                </Link>
                <Link
                  href="/live"
                  onClick={() => onClose(false)}
                  className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] p-3 transition hover:border-red-500/50 hover:bg-red-500/10"
                >
                  <span className="grid h-8 w-8 place-items-center rounded-xl bg-red-500/20 text-red-400">📺</span>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-white">Live TV</p>
                    <p className="truncate text-[10px] text-zinc-500">80+ Channels</p>
                  </div>
                </Link>
                <Link
                  href="/music"
                  onClick={() => onClose(false)}
                  className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] p-3 transition hover:border-emerald-500/50 hover:bg-emerald-500/10"
                >
                  <span className="grid h-8 w-8 place-items-center rounded-xl bg-emerald-500/20 text-emerald-400">🎵</span>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-white">Music</p>
                    <p className="truncate text-[10px] text-zinc-500">Tamil Hits</p>
                  </div>
                </Link>
                <Link
                  href="/classics"
                  onClick={() => onClose(false)}
                  className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] p-3 transition hover:border-amber-500/50 hover:bg-amber-500/10"
                >
                  <span className="grid h-8 w-8 place-items-center rounded-xl bg-amber-500/20 text-amber-300">🎞️</span>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-white">ReTro</p>
                    <p className="truncate text-[10px] text-zinc-500">Retro Cinema</p>
                  </div>
                </Link>
              </div>
            </div>
          ) : status === 'loading' ? (
            <div className="flex items-center justify-center gap-3 p-8 text-sm text-zinc-400">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-red-500" />
              Searching TMDB titles...
            </div>
          ) : status === 'error' ? (
            <div role="alert" className="p-8 text-center text-sm text-zinc-300">Search is temporarily unavailable. <button type="button" className="underline" onClick={() => { const value = query; setQuery(''); setTimeout(() => setQuery(value), 0); }}>Retry</button></div>
          ) : results.length === 0 ? (
            <div className="p-8 text-center text-sm text-zinc-500">
              No results found for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            <div className="space-y-1">
              {results.map((item, index) => {
                const active = index === selectedIndex;
                return (
                  <Link
                    key={scope === 'live' ? item.id : `${item.type}-${item.tmdbId}`}
                    href={scope === 'live' ? '#' : watchHref(item, 'home')}
                    onClick={(event) => { event.preventDefault(); onClose(false); openResult(item); }}
                    onMouseEnter={() => setSelectedIndex(index)}
                    className={`flex items-center gap-3.5 rounded-2xl p-2.5 transition ${
                      active
                        ? 'bg-gradient-to-r from-red-600/20 via-purple-600/20 to-transparent border border-red-500/40 text-white'
                        : 'text-zinc-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="h-16 w-11 shrink-0 overflow-hidden rounded-xl bg-zinc-900">
                      {item.posterUrl ? (
                        <img
                          src={item.posterUrl}
                          srcSet={tmdbImageSrcSet(item.posterUrl, ['w92', 'w185']) || undefined}
                          sizes={tmdbImageSrcSet(item.posterUrl, ['w92', 'w185']) ? '44px' : undefined}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="grid h-full place-items-center text-xs text-txt-4">🎬</div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-black text-white">{item.title}</p>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                          item.type === 'series' ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30' : 'bg-red-500/20 text-red-300 border border-red-500/30'
                        }`}>
                          {scope === 'live' ? 'Channel' : item.type === 'series' ? 'Series' : 'Movie'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        {item.releaseDate ? String(item.releaseDate).slice(0, 4) : ''}
                        {item.rating ? ` • ★ ${Number(item.rating).toFixed(1)}` : ''}
                      </p>
                      {item.synopsis ? (
                        <p className="mt-1 line-clamp-1 text-xs text-zinc-500">{item.synopsis}</p>
                      ) : null}
                    </div>
                    <span className="mr-2 text-xs text-zinc-500">→</span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-white/10 px-4 py-2.5 text-[11px] text-zinc-500">
          <div className="flex items-center gap-2">
            <span>Navigation:</span>
            <kbd className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px]">↑</kbd>
            <kbd className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px]">↓</kbd>
            <kbd className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px]">↵</kbd>
          </div>
          <span>{labels[scope]}</span>
        </div>
      </div>
    </div>
  );
}
