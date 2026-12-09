'use client';
import Link, { useLinkStatus } from 'next/link';
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { warmSection } from '@/lib/sectionWarm';

/** Navigation feedback and bounded intent/idle prefetching for section switches. */

/**
 * `useLinkStatus` only works inside the `<Link>`, so the state is applied to the
 * anchor element itself rather than to an extra wrapper — a wrapper span would
 * change the nav item's flex layout, and the shell must not move while loading.
 */
function Pending({ label }) {
  const { pending } = useLinkStatus();
  const marker = useRef(null);
  useEffect(() => {
    const anchor = marker.current?.closest('a');
    if (!anchor) return;
    anchor.classList.toggle('is-pending', Boolean(pending));
    if (pending) anchor.setAttribute('aria-busy', 'true');
    else anchor.removeAttribute('aria-busy');
  }, [pending]);
  return <span ref={marker} className="sr-only" role="status">{pending ? `Opening ${label}…` : ''}</span>;
}

function useIdleWarm(href) {
  const router = useRouter();
  const done = useRef(false);
  useEffect(() => {
    if (!href || done.current) return undefined;
    const connection = navigator.connection;
    if (connection?.saveData || /2g/.test(connection?.effectiveType || '')) return undefined;
    const run = () => { done.current = true; router.prefetch(href); warmSection(href, { idle: true }); };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 5000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(run, 3000);
    return () => window.clearTimeout(timer);
  }, [href, router]);
  return null;
}

export default function SectionLink({
  children, label = 'section', href, idleWarm = false, onPointerEnter, onFocus, onTouchStart, ...props
}) {
  const router = useRouter();
  useIdleWarm(idleWarm ? href : '');
  const warm = () => {
    if (navigator.connection?.saveData || /2g/.test(navigator.connection?.effectiveType || '')) return;
    router.prefetch(href);
    warmSection(href);
  };
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onPointerEnter={(event) => { onPointerEnter?.(event); warm(); }}
      onFocus={(event) => { onFocus?.(event); warm(); }}
      onTouchStart={(event) => { onTouchStart?.(event); warm(); }}
    >
      {children}
      <Pending label={label} />
    </Link>
  );
}
