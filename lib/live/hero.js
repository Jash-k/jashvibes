/**
 * lib/live/hero.js — the owner-controlled live homepage hero.
 *
 * A single LiveChannel flagged `hero: true` takes over the homepage banner
 * from the normal movie hero. The slide deep-links into /live?channel=<id>,
 * which the Live page turns into an auto-play selection. Pure helpers only.
 */

export const LIVE_HERO_NONE = Object.freeze({ active: false });

/** Deep link consumed by components/live/LivePage.jsx on mount. */
export function liveHeroHref(channelId) {
  return `/live?channel=${encodeURIComponent(String(channelId))}`;
}

/** Map a stored LiveChannel row to the hero slide shape, or null. */
export function buildLiveHeroSlide(channel = null) {
  if (!channel || !channel.channelId || channel.hidden) return null;
  const art = channel.logo || '';
  return {
    live: true,
    title: channel.name || 'Live TV',
    type: 'live',
    href: liveHeroHref(channel.channelId),
    posterUrl: art,
    backdropUrl: art,
    chips: ['LIVE'],
    note: 'Streaming now — tap to watch',
  };
}

/** Public API payload for /api/live/hero. */
export function liveHeroResponse(channel = null) {
  const slide = buildLiveHeroSlide(channel);
  if (!slide) return LIVE_HERO_NONE;
  return { active: true, channelId: channel.channelId, forceProxy: Boolean(channel.forceProxy), slide };
}
