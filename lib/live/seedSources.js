/**
 * lib/live/seedSources.js — the sources a brand-new install starts with.
 *
 * This is a SEED, not a registry: the database is the source of truth. It is
 * written once when `livesources` is empty (or when the owner presses
 * "Restore defaults"), and after that the admin owns the list — edit, turn
 * off or delete any of these and nothing puts them back.
 *
 * Every source is ON: they are all kept in sync, so whichever one a viewer
 * (or the admin) picks is ready at once. `DEFAULT_SOURCE_ID` is the one /live
 * opens with. Nothing ever falls over to a second feed by itself — a viewer
 * who wants another source picks it by hand.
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
    note: 'Jio set-top-box streams with a 6-hour token and ClearKey keys. The widest Tamil list of the Jio feeds.',
  },
  {
    sourceId: 'jio-stb-mirror',
    label: 'JioTV+ STB (mirror)',
    type: 'json',
    url: 'https://stream4liv.netlify.app/api/jiostb',
    order: 20,
    jio: true,
    tamil: '',
    note: 'The same STB feed on a second host, with the same tokens. Use it if the first host is down.',
  },
  {
    sourceId: 'jio-lodalahsun',
    label: 'JioTV+ STB (lodalahsun)',
    type: 'm3u',
    url: 'https://lodalahsun.com/',
    order: 30,
    jio: true,
    tamil: '',
    note: 'The same Jio streams on a third host, with a new 6-hour token on every request. About 160 extra channels, a few dozen fewer Tamil ones.',
  },
  {
    sourceId: 'jio-worker-m3u',
    label: 'JioTV Worker playlist',
    type: 'm3u',
    url: 'https://jiobkl.ytzinadabaad.workers.dev/',
    order: 40,
    jio: true,
    tamil: '',
    note: 'Third-party playlist. Sync and playback depend on its operator, your network and player.',
  },
  {
    sourceId: 'jio-plugx-m3u',
    label: 'JioTV PlugX playlist',
    type: 'm3u',
    url: 'https://plugxaura.app/stb/playlist.php',
    order: 41,
    jio: true,
    tamil: '',
    note: 'Third-party playlist. Sync and playback depend on its operator, your network and player.',
  },
  {
    sourceId: 'tamil-local',
    label: 'Tamil Local Cable',
    type: 'm3u',
    url: 'https://raw.githubusercontent.com/amazeyourself/tamil-local-iptv/main/channels.m3u',
    order: 50,
    jio: false,
    tamil: 'hint',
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
    note: 'India list filtered to Tamil channels at sync time.',
  },
]);

/** The source /live opens with until the admin picks another. */
export const DEFAULT_SOURCE_ID = 'jio-stb';

/** A stable, readable id from a label ("Tamil Local Cable" → "tamil-local-cable"). */
export function sourceIdFromLabel(label = '') {
  const slug = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || `source-${Date.now().toString(36)}`;
}
