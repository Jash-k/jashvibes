/**
 * lib/live/sources.js — which source a request shows. Pure module: no
 * database, no fetch, so the rule is testable on its own.
 *
 * Every source that is on can be asked for by id. A request that names no
 * source — or one that is off or gone — gets the default, and an install
 * without a default gets the first source in list order.
 */

export const MANUAL_SOURCE = Object.freeze({ sourceId: 'manual', label: 'Manual', order: 9999, type: 'manual' });

/**
 * @param {Array} sources      LiveSource rows, already sorted by order, label
 * @param {string} requestedId the `source` query parameter, if any
 * @returns the source to show, or null when none is on
 */
export function pickSource(sources = [], requestedId = '') {
  const on = (sources || []).filter((source) => source && source.enabled !== false);
  if (!on.length) return null;
  return on.find((source) => source.sourceId === requestedId)
    || on.find((source) => source.isDefault === true)
    || on[0];
}

/** The source list as the page and the switcher need it (hand-added channels last). */
export function clientSources(sources = []) {
  return [...(sources || []), MANUAL_SOURCE].map((source) => ({
    id: source.sourceId,
    label: source.label,
    order: Number(source.order ?? 100),
    type: source.type,
    count: Number(source.count || 0),
    lastError: source.lastError || '',
    lastSyncAt: source.lastSyncAt || null,
    isDefault: source.isDefault === true,
  }));
}
