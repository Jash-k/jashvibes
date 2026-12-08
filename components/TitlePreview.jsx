'use client';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { isFavoriteItem, makeWatchKey, toggleFavoriteItem, useLibraryVersion } from '@/lib/watchStore';

/** Touch-friendly detail sheet, with the same title and action as the poster. */
export default function TitlePreview({ item, onPlay, onClose }) {
  const panel = useRef(null), close = useRef(onClose); close.current = onClose;
  useLibraryVersion();
  const id = item.tmdbId;
  const key = id ? makeWatchKey({ type: item.type || (item.isSeries ? 'series' : 'movie'), tmdbId: id }) : '';
  const favorite = key && isFavoriteItem(key);
  useEffect(() => {
    const previous = document.activeElement;
    panel.current?.querySelector('button')?.focus();
    const keydown = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return; }
      if (event.key !== 'Tab') return;
      const nodes = [...(panel.current?.querySelectorAll('button,a[href]') || [])].filter(node => !node.disabled);
      if (!nodes.length) return;
      if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1).focus(); }
      else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0].focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => { document.removeEventListener('keydown', keydown); previous?.focus?.(); };
  }, []);
  const poster = item.posterUrl || item.poster;
  return createPortal(<div className="jv-preview-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={panel} className="jv-preview-sheet" role="dialog" aria-modal="true" aria-label={item.title || 'Title details'}>
      <button type="button" className="jv-preview-close" onClick={onClose} aria-label="Close title details">×</button>
      <div className="jv-preview-visual">{poster ? <img src={poster} alt="" /> : null}</div>
      <div className="jv-preview-body"><p className="jv-preview-kicker">{item.type === 'series' || item.isSeries ? 'Series' : 'Film'}{item.year ? ` · ${item.year}` : ''}</p><h2>{item.title}</h2><p>{item.synopsis || 'Explore available sources and start watching.'}</p>
        <div className="jv-preview-actions"><button type="button" className="jv-btn jv-btn-brand" onClick={onPlay}>▶ Watch now</button>{key ? <button type="button" className="jv-btn jv-btn-ghost" aria-pressed={!!favorite} onClick={() => toggleFavoriteItem({ key, type: item.type || (item.isSeries ? 'series' : 'movie'), tmdbId: id, title: item.title, posterUrl: poster, year: item.year })}>{favorite ? '★ Saved' : '☆ My List'}</button> : null}</div>
      </div>
    </section>
  </div>, document.body);
}
