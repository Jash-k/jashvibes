'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { visibleNavItems } from '@/components/navItems';

let enabled = false;
let pending = null;
let revision = 0;
// The rail's own question ("is Stremio switched on?") is not section content: it is asked on
// every route change, on focus and every 30 s. Answering it from the last answer for a minute
// keeps one small request out of every switch, and it never holds the ring open.
const ANSWER_TTL_MS = 60_000;
let answeredAt = 0;
const listeners = new Set();
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
const snapshot = () => enabled;
const serverSnapshot = () => false;
function publish(value) {
  if (enabled === value) return;
  enabled = value;
  listeners.forEach(listener => listener());
}
async function refresh({ force = false } = {}) {
  if (pending) return pending;
  if (!force && answeredAt && Date.now() - answeredAt < ANSWER_TTL_MS) return undefined;
  const version = revision;
  pending = fetch('/api/providers', { cache: 'no-store', background: true })
    .then(async response => {
      if (!response.ok) throw new Error('Provider settings unavailable');
      const data = await response.json();
      if (version === revision) publish(data.providers?.some(p => p.id === 'stremio' && p.enabled === true) === true);
    })
    .catch(() => { if (version === revision) publish(false); })
    .finally(() => { pending = null; answeredAt = Date.now(); });
  return pending;
}

/** One shared store keeps desktop/mobile consistent; fail closed until loaded. */
export default function useVisibleNavItems() {
  const pathname = usePathname();
  const stremioEnabled = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  useEffect(() => {
    refresh();
    const update = event => {
      if (typeof event.detail?.enabled === 'boolean') {
        revision++;
        publish(event.detail.enabled);
      } else refresh({ force: true });
    };
    // Focus, visibility and the 30 s tick are explicit re-checks: they go to the network.
    const focus = () => refresh({ force: true });
    const visible = () => { if (!document.hidden) refresh({ force: true }); };
    const timer = setInterval(visible, 30000);
    window.addEventListener('jash:stremio-access', update);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('jash:stremio-access', update);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [pathname]);
  return visibleNavItems(stremioEnabled);
}
