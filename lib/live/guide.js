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
/** ID first; an exact name is only used if it maps to a single guide ID. */
export function currentProgramme(rows, ids, now = Date.now(), names = [], channels = []) {
  const active = (rows || []).filter(row => row.start <= now && now < row.end);
  const keys = new Set((ids || []).filter(Boolean).map(id => String(id).toLowerCase()));
  let programme = active.find(row => keys.has(row.channelId.toLowerCase()));
  if (!programme && names.length) {
    const wanted = new Set(names.map(nameKey).filter(Boolean));
    const matching = new Set((channels || []).filter(channel => (channel.names || []).some(name => wanted.has(nameKey(name)))).map(channel => channel.id.toLowerCase()));
    if (matching.size === 1) programme = active.find(row => matching.has(row.channelId.toLowerCase()));
  }
  if (!programme) return null;
  return { ...programme, progress: Math.max(0, Math.min(100, ((now - programme.start) / (programme.end - programme.start)) * 100)) };
}
