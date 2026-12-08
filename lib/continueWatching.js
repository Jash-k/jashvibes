/** Local-only resume history for native on-demand video. Embedded players do not expose progress. */
const KEY = 'jash:continue-watching:v2';
const EVENT = 'jash:continue-watching-change';
export function getContinueWatching() {
  if (typeof window === 'undefined') return [];
  try { const rows = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(rows) ? rows : []; } catch { return []; }
}
export function saveContinueWatching(entry, position, duration) {
  if (!entry?.key || !entry?.href || !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return;
  const rows = getContinueWatching().filter((row) => row.key !== entry.key);
  if (position >= 10 && position < duration - 30 && position / duration < 0.95) {
    rows.unshift({ ...entry, position, duration, updatedAt: Date.now() });
  }
  try { localStorage.setItem(KEY, JSON.stringify(rows.slice(0, 30))); window.dispatchEvent(new Event(EVENT)); } catch { /* storage unavailable */ }
}
export function removeContinueWatching(key) {
  try { localStorage.setItem(KEY, JSON.stringify(getContinueWatching().filter((row) => row.key !== key))); window.dispatchEvent(new Event(EVENT)); } catch { /* storage unavailable */ }
}
export function subscribeContinueWatching(callback) {
  const storage = (event) => { if (!event.key || event.key === KEY) callback(); };
  window.addEventListener(EVENT, callback); window.addEventListener('storage', storage);
  return () => { window.removeEventListener(EVENT, callback); window.removeEventListener('storage', storage); };
}
