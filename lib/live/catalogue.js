/**
 * lib/live/catalogue.js — stored rows → the channel cards a viewer sees.
 *
 * One card per channel name WITHIN one source: every stream that source lists
 * for the name is a variant of the card, best quality first. A card never
 * mixes sources, so when the player walks a card's variants it stays on the
 * one feed /live is wired to — there is no fall-over to another source.
 *
 * Pure module: no database, no fetch.
 */

import { LIVE_CATEGORIES, featuredRank, normalizeChannelName } from '@/lib/live/categories';

// Quality words a feed puts in a channel name, best first.
const NAME_QUALITY = [
  { rank: 4, rx: /\b(uhd|4k|2160p?)\b/i },
  { rank: 3, rx: /\b(fhd|full\s?hd|1080p?)\b/i },
  { rank: 2, rx: /\b(hd|720p?)\b/i },
  { rank: 1, rx: /\b(sd|576p?|480p?|360p?)\b/i },
];
// The same words as their own part of a URL path: Star_Vijay_HD_BTS, Colors_SD_MOB.
const URL_QUALITY = [
  { rank: 4, rx: /(?:^|[^a-z0-9])(uhd|4k|2160p?)(?:[^a-z0-9]|$)/i },
  { rank: 3, rx: /(?:^|[^a-z0-9])(fhd|1080p?)(?:[^a-z0-9]|$)/i },
  { rank: 2, rx: /(?:^|[^a-z0-9])(hd|720p?)(?:[^a-z0-9]|$)/i },
  { rank: 1, rx: /(?:^|[^a-z0-9])(sd|576p?|480p?|360p?)(?:[^a-z0-9]|$)/i },
];

/**
 * How good a stream is, as far as the feed says: 4 = UHD … 1 = SD, 0 = it did
 * not say. The name wins; the URL path is only read when the name is silent.
 * This is what puts "… HD" before "… SD" in a card's variant ladder.
 */
export function variantQualityRank(doc = {}) {
  const name = String(doc.name || '');
  for (const tier of NAME_QUALITY) if (tier.rx.test(name)) return tier.rank;
  const path = String(doc.url || '').replace(/^https?:\/\/[^/]+/i, '').split('?')[0];
  for (const tier of URL_QUALITY) if (tier.rx.test(path)) return tier.rank;
  return 0;
}

/**
 * @param {Array} docs     LiveChannel rows (already projected to the fields below)
 * @param {Array} sources  the enabled LiveSource rows, any order
 */
export function buildCatalogue(docs = [], sources = []) {
  const sourceById = new Map(sources.map((source) => [source.sourceId, source]));
  const groups = new Map();
  let totalVariants = 0;

  for (const doc of docs) {
    if (doc.hidden || !doc.url) continue;
    const source = sourceById.get(doc.sourceId);
    if (!source) continue;
    const key = doc.groupKey || normalizeChannelName(doc.name) || doc.channelId;
    // The source is part of the bucket, so a card is always one source's view
    // of one channel.
    const bucket = `${doc.sourceId}\u0000${key}`;
    let group = groups.get(bucket);
    if (!group) {
      group = { id: key, key, sourceId: doc.sourceId, order: Number(source.order ?? 100), name: doc.name, altName: '', logo: '', category: 'other', tamil: false, variants: [] };
      groups.set(bucket, group);
    }
    group.variants.push({
      channelId: doc.channelId,
      tvgId: doc.tvgId || '',
      sourceId: doc.sourceId,
      sourceLabel: source.label,
      order: Number(source.order ?? 100),
      format: doc.format || 'other',
      tamil: Boolean(doc.tamil),
      category: doc.category || 'other',
      name: doc.name,
      altName: doc.altName || '',
      logo: doc.logo || '',
      quality: variantQualityRank(doc),
    });
    totalVariants += 1;
  }

  for (const group of groups.values()) {
    group.variants.sort((a, b) => b.quality - a.quality
      || a.order - b.order
      || a.sourceLabel.localeCompare(b.sourceLabel)
      // A URL with no manifest extension is the least certain guess.
      || Number(a.format === 'other') - Number(b.format === 'other')
      || a.name.localeCompare(b.name)
      || a.channelId.localeCompare(b.channelId));
    const lead = group.variants[0];
    group.name = lead.name;
    // The best stream names the card; a logo or Tamil name is taken from
    // whichever stream of the same source has one.
    group.altName = lead.altName || group.variants.find((variant) => variant.altName)?.altName || '';
    group.logo = lead.logo || group.variants.find((variant) => variant.logo)?.logo || '';
    group.category = lead.category;
    group.tamil = group.variants.some((variant) => variant.tamil);
    group.categories = [...new Set(group.variants.map((variant) => variant.category))];
    // The per-variant copies are only needed to pick the lead; the card itself
    // carries them. A variant keeps its own name only when the feed named it
    // differently (Star Vijay HD, Star Vijay SD …), so the stream ladder can
    // tell two streams of one source apart.
    for (const variant of group.variants) {
      if (variant.name === lead.name) delete variant.name;
      delete variant.altName;
      delete variant.logo;
      delete variant.order;
      delete variant.quality;
    }
  }

  // Card ids are what favourites and the tuned channel are keyed by, so they
  // must be unique and must not change when the admin switches source. A feed
  // card is its normalised name; a hand-added card is prefixed, so it never
  // merges into a feed card's ladder. The `@source` suffix only ever appears
  // if two sources are passed in, which the single-source rule prevents.
  const used = new Set();
  const ordered = [...groups.values()].sort((a, b) => a.order - b.order || a.sourceId.localeCompare(b.sourceId));
  for (const group of ordered) {
    group.id = group.sourceId === 'manual' ? `manual:${group.key}` : group.key;
    if (used.has(group.id)) group.id = `${group.id}@${group.sourceId}`;
    used.add(group.id);
    delete group.key;
    delete group.sourceId;
    delete group.order;
  }

  const list = [...groups.values()].sort((a, b) => featuredRank(a.id) - featuredRank(b.id)
    || a.name.localeCompare(b.name));

  return { groups: list, totalVariants };
}

/** Category tabs with the number of cards in each. */
export function countCategories(groups = []) {
  return LIVE_CATEGORIES.map((category) => ({
    ...category,
    count: groups.filter((group) => group.categories.includes(category.id)).length,
  }));
}

/** Does this card match a search typed in English or Tamil? */
export function groupMatches(group = {}, query = '') {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return true;
  const haystack = `${group.name} ${group.altName || ''} ${group.category || ''} ${(group.variants || []).map((variant) => variant.sourceLabel).join(' ')}`.toLowerCase();
  return haystack.includes(needle);
}
