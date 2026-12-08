/** JSON guide support; XMLTV uses the same normalized representation. */
export function normalizeGuide(payload) {
  const rows = Array.isArray(payload) ? payload : payload?.programmes;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, 100000).map(row => {
    const channelId = String(row?.channelId || '').trim().slice(0, 120);
    const title = String(row?.title || '').trim().slice(0, 200);
    const validTime = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? Date.parse(value) : NaN;
    const start = validTime(row?.start), end = validTime(row?.end);
    return { channelId, title, start, end };
  }).filter(row => row.channelId && row.title && Number.isFinite(row.start) && Number.isFinite(row.end) && row.end > row.start);
}
function nameKey(value) { return String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' '); }
/** Resolve one guide channel by ID first, then by an unambiguous exact name. */
export function channelProgrammes(rows, ids, now = Date.now(), names = [], channels = []) {
  const upcoming = (rows || []).filter(row => row.end > now);
  const keys = new Set((ids || []).filter(Boolean).map(id => String(id).toLowerCase()));
  let match = upcoming.find(row => keys.has(row.channelId.toLowerCase()));
  if (!match && names.length) {
    const wanted = new Set(names.map(nameKey).filter(Boolean));
    const matching = new Set((channels || []).filter(channel => (channel.names || []).some(name => wanted.has(nameKey(name)))).map(channel => channel.id.toLowerCase()));
    if (matching.size === 1) match = upcoming.find(row => matching.has(row.channelId.toLowerCase()));
  }
  if (!match) return [];
  return upcoming.filter(row => row.channelId.toLowerCase() === match.channelId.toLowerCase()).sort((a, b) => a.start - b.start);
}
export function currentProgramme(rows, ids, now = Date.now(), names = [], channels = []) {
  // Select the channel from currently airing rows first, preserving existing matching behaviour.
  const programme = channelProgrammes((rows || []).filter(row => row.start <= now && now < row.end), ids, now, names, channels)[0];
  if (!programme) return null;
  return { ...programme, progress: Math.max(0, Math.min(100, ((now - programme.start) / (programme.end - programme.start)) * 100)) };
}
