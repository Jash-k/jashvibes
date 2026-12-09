'use client';

import { useId, useRef, useState } from 'react';

/** A compact row controller; arrows on a focused tile move to the neighbouring title. */
export default function HomeRowNavigation({ label, children, className = 'jv-row-strip', list = true }) {
  const strip = useRef(null);
  const id = useId();
  const [edges, setEdges] = useState({ left: false, right: true });
  const update = () => {
    const el = strip.current;
    if (el) setEdges({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  };
  const scroll = (direction) => {
    const el = strip.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.max(160, el.clientWidth * 0.8), behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const keyDown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
    const el = strip.current;
    const tile = event.target.closest('[data-home-tile]');
    if (!el || !tile || !el.contains(tile)) return;
    const tiles = [...el.querySelectorAll('[data-home-tile]')];
    const next = tiles[tiles.indexOf(tile) + (event.key === 'ArrowRight' ? 1 : -1)];
    const selector = 'a[href], button:not(:disabled), [tabindex="0"]';
    const target = next?.matches(selector) ? next : next?.querySelector(selector);
    if (!target) return; // At the end, allow the TV/browser to navigate normally.
    event.preventDefault();
    target.focus({ preventScroll: true });
    const left = el.scrollLeft + next.getBoundingClientRect().left - el.getBoundingClientRect().left;
    if (left < el.scrollLeft) el.scrollTo({ left: Math.max(0, left - 12), behavior: 'auto' });
    else if (left + next.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollTo({ left: left + next.offsetWidth - el.clientWidth + 12, behavior: 'auto' });
  };
  return <div className="jv-home-row-navigation">
    <div className="jv-home-row-controls" aria-label={`${label} navigation`}>
      <button type="button" aria-label={`Scroll ${label} left`} aria-controls={id} onClick={() => scroll(-1)} onFocus={update} className={!edges.left ? 'is-edge' : ''}>‹</button>
      <span aria-hidden="true" />
      <button type="button" aria-label={`Scroll ${label} right`} aria-controls={id} onClick={() => scroll(1)} onFocus={update} className={!edges.right ? 'is-edge' : ''}>›</button>
    </div>
    <div id={id} ref={strip} className={className} role={list ? 'list' : undefined} aria-label={label} onScroll={update} onKeyDown={keyDown}>{children}</div>
  </div>;
}
