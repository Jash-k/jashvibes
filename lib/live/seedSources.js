/**
 * lib/live/seedSources.js — the sources a brand-new install starts with.
 *
 * This is a SEED, not a registry: the database is the source of truth. It is
 * written once when `livesources` is empty (or when the owner presses
 * "Restore default sources"), and after that the admin owns the list — edit,
 * switch or delete any of these and nothing puts them back.
 *
 * /live is wired to ONE source at a time. The one marked `active` here is the
 * only one switched on; the admin picks another by hand, and nothing ever
 * falls over to a second feed. `order` is only the order of the list.
 */

export const SEED_SOURCES = Object.freeze([
  {
    sourceId: 'jio-stb',
    label: 'JioTV+ STB',
    type: 'json',
    url: 'https://sportlink-tv10.pages.dev/jtvplus3.json',
    order: 10,
    jio: true,
    tamil: '',
    active: true,
    note: 'Jio set-top-box streams with a 6-hour token and ClearKey keys. Plays on its own.',
  },
  {
    sourceId: 'jio-stb-mirror',
    label: 'JioTV+ STB (mirror)',
    type: 'json',
    url: 'https://stream4liv.netlify.app/api/jiostb',
    order: 20,
    jio: true,
    tamil: '',
    active: false,
    note: 'The same STB feed on a second host. Use it if the first host is down.',
  },
  {
    sourceId: 'jio-mobile',
    label: 'JioTV+ Mobile',
    type: 'm3u',
    url: 'https://jiobkl.ytzinadabaad.workers.dev/',
    order: 30,
    jio: true,
    tamil: '',
    active: false,
    note: 'Mobile renditions with a site-wide token and ClearKey keys.',
  },
  {
    sourceId: 'jio-web',
    label: 'JioTV+ Web',
    type: 'json',
    url: 'https://jtvxweb.pages.dev/jstr4web.json',
    order: 40,
    jio: true,
    tamil: '',
    active: false,
    note: 'Key list without tokens. As the only source it has no token, so its streams cannot play.',
  },
  {
    sourceId: 'tamil-local',
    label: 'Tamil Local Cable',
    type: 'm3u',
    url: 'https://raw.githubusercontent.com/amazeyourself/tamil-local-iptv/main/channels.m3u',
    order: 50,
    jio: false,
    tamil: 'hint',
    active: false,
    note: 'Tamil Nadu cable channels with Tamil names and logos. Plain HLS.',
  },
  {
    sourceId: 'tamil-gemini',
    label: 'Tamil Playlist (tv-by-Gemini)',
    type: 'm3u',
    url: 'https://raw.githubusercontent.com/nuttle-nuttterr/tv-by-Gemini/main/master_playlist.m3u',
    order: 60,
    jio: false,
    tamil: '',
    active: false,
    note: 'Combined Tamil playlist, rebuilt by its author every 6 hours.',
  },
  {
    sourceId: 'iptv-org-tamil',
    label: 'iptv-org Tamil',
    type: 'm3u',
    url: 'https://iptv-org.github.io/iptv/languages/tam.m3u',
    order: 70,
    jio: false,
    tamil: 'hint',
    active: false,
    note: 'Public Tamil-language list, plain HLS.',
  },
  {
    sourceId: 'iptv-org-india',
    label: 'iptv-org India (Tamil only)',
    type: 'm3u',
    url: 'https://iptv-org.github.io/iptv/countries/in.m3u',
    order: 80,
    jio: false,
    tamil: 'filter',
    active: false,
    note: 'India list filtered to Tamil channels at sync time.',
  },
]);

/** The source a brand-new install is wired to. */
export const DEFAULT_ACTIVE_SOURCE_ID = SEED_SOURCES.find((source) => source.active)?.sourceId || '';

/** A stable, readable id from a label ("Tamil Local Cable" → "tamil-local-cable"). */
export function sourceIdFromLabel(label = '') {
  const slug = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || `source-${Date.now().toString(36)}`;
}
