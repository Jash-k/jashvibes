import { vaultUpdatedTime } from './vaultBrowse.js';

/** Same stable ordering as the Vault comparators, with expensive keys computed once. */
export function sortVaultResults(items = [], sort = 'source') {
  if (sort === 'source') {
    return items.map((item) => {
      const order = item?.sourceOrder;
      const ranked = Boolean(order && Number.isInteger(order.year) && Number.isInteger(order.position) && order.position >= 0);
      return { item, ranked, year: ranked ? order.year : 0, position: ranked ? order.position : 0,
        added: ranked ? 0 : (Date.parse(item.addedAt) || 0), id: String(item.id) };
    }).sort((a, b) => {
      if (a.ranked && b.ranked) return b.year - a.year || a.position - b.position || a.id.localeCompare(b.id);
      if (a.ranked || b.ranked) return a.ranked ? -1 : 1;
      return b.added - a.added || a.id.localeCompare(b.id);
    }).map(({ item }) => item);
  }
  if (sort === 'latest' || sort === 'added') {
    return items.map((item) => ({ item, time: sort === 'latest' ? vaultUpdatedTime(item) : (Date.parse(item.addedAt) || 0) }))
      .sort((a, b) => b.time - a.time).map(({ item }) => item);
  }
  const list = items.slice();
  if (sort === 'year') list.sort((a, b) => b.year - a.year);
  else if (sort === 'rating') list.sort((a, b) => b.rating - a.rating);
  else if (sort === 'sources') list.sort((a, b) => b.embedCount - a.embedCount);
  else list.sort((a, b) => a.title.localeCompare(b.title));
  return list;
}
