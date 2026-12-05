/**
 * lib/live/alternatives.js — the same channel on the OTHER sources.
 *
 * This is the data behind the viewer's manual fallback: when a channel does
 * not play on the source it was opened from, the error screen can offer
 * "Play from <source>" for every other source that lists the same channel.
 * Nothing here runs by itself — the viewer taps.
 *
 * Pure module: no database, no fetch.
 */

import { normalizeChannelName } from '@/lib/live/categories';
import { variantQualityRank } from '@/lib/live/catalogue';

/** The grouping key a row shares with its siblings on another source. */
export function alternativeKey(row = {}) {
  return row.groupKey || normalizeChannelName(row.name) || '';
}

/**
 * @param {Array} rows     LiveChannel rows that carry the channel's key
 * @param {object} target  the row the viewer was watching ({ channelId, sourceId, groupKey, name })
 * @param {Array} sources  the sources that are on (rows of any other source are ignored)
 * @returns one row per other source — its best stream — in source list order
 */
export function buildAlternatives(rows = [], target = {}, sources = []) {
  const key = alternativeKey(target);
  if (!key || !target.channelId) return [];
  const labelById = new Map((sources || []).map((source) => [source.sourceId, source.label]));
  const orderById = new Map((sources || []).map((source, index) => [source.sourceId, index]));
  const best = new Map();
  for (const row of rows || []) {
    if (!row || row.channelId === target.channelId || row.sourceId === target.sourceId) continue;
    if (row.hidden || !row.url || !labelById.has(row.sourceId)) continue;
    if (alternativeKey(row) !== key) continue;
    const current = best.get(row.sourceId);
    if (!current || variantQualityRank(row) > variantQualityRank(current)) best.set(row.sourceId, row);
  }
  return [...best.values()]
    .sort((a, b) => (orderById.get(a.sourceId) ?? 9999) - (orderById.get(b.sourceId) ?? 9999))
    .map((row) => ({
      sourceId: row.sourceId,
      label: labelById.get(row.sourceId) || row.sourceId,
      channelId: row.channelId,
      name: row.name || '',
      format: row.format || 'other',
    }));
}
