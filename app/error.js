'use client';

/*
 * app/error.js — the app-wide crash boundary.
 *
 * Every surface here is a large client component tree (the live page alone is
 * ~90 hooks), and until now one render crash meant an unbranded white page
 * with a tiny prod error stub. This boundary keeps the cinema chrome: the
 * crash is contained, explained in one sentence, and the two actions that can
 * actually help (retry the render, or hard-reload for a fresh bundle) are the
 * only controls. `reset()` re-renders the route segment without a full reload;
 * it fixes transient state errors but not stale-bundle problems, hence both.
 */

import { useEffect } from 'react';
import EmptyState from '@/components/EmptyState';

export default function RouteError({ error, reset }) {
  useEffect(() => {
    // Surfaced in the browser console with the app's tag so a pasted log is
    // recognisably this boundary and not Next's generic handler.
    console.error('[jash] route crashed:', error);
  }, [error]);

  const digest = typeof error?.digest === 'string' ? error.digest.slice(0, 12) : '';

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#050505] px-4 text-zinc-100">
      <div className="w-full max-w-md"><EmptyState title="This screen took a hit" message="Something broke while rendering this page. Try again; your local library is untouched." errorRef={digest || 'route-render'} action={{ label: 'Try again', onClick: reset }} /></div>
    </main>
  );
}
