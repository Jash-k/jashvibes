import assert from 'node:assert/strict';
import { sourceOrderFirst, latestVaultFirst } from '../lib/vaultBrowse.js';
import { sortVaultResults } from '../lib/vaultSort.js';
const items = Array.from({ length: 6000 }, (_, i) => ({
  id: `id-${i}`, title: `Title ${i}`, year: 1980 + i % 50, rating: i % 10, embedCount: i % 9,
  sourceOrder: i % 3 ? { year: 1990 + i % 30, position: i % 100 } : (i % 6 ? null : { year: 'bad', position: -1 }),
  addedAt: i % 5 ? `202${i % 5}-01-01T00:00:00Z` : 'invalid', updatedAt: i % 4 ? `202${i % 4}-02-01` : '',
}));
for (const [mode, cmp] of [
  ['source', sourceOrderFirst], ['latest', latestVaultFirst],
  ['added', (a,b) => (Date.parse(b.addedAt) || 0) - (Date.parse(a.addedAt) || 0)],
  ['year', (a,b) => b.year-a.year], ['rating', (a,b) => b.rating-a.rating],
  ['sources', (a,b) => b.embedCount-a.embedCount], ['title', (a,b) => a.title.localeCompare(b.title)],
]) {
  const actual = sortVaultResults(items, mode).map(x => x.id);
  const expected = [...items].sort(cmp).map(x => x.id);
  assert.deepEqual(actual, expected, `${mode} ordering`);
}
console.log('Vault fast sort: all seven orderings match existing comparators on 6000 records.');
