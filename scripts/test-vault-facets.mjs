import assert from 'node:assert/strict';
import { countVaultFacetValues, eraOf, sourceBucket } from '../lib/vaultFacets.js';
import { hasVaultQuality } from '../lib/vaultSummary.js';

// Compare the single-pass counter to the old straightforward filtering definition.
const rows = Array.from({ length: 5000 }, (_, i) => ({
  year: [0, 1978, 1988, 1995, 2005, 2015, 2024][i % 7],
  rating: [0, 4, 5, 6.5, 7, 8, 9][i % 7],
  language: ['', 'ta', 'hi', 'en'][i % 4],
  embedCount: i % 8,
  letter: 'ABZ#'[i % 4],
  qualities: [['720p'], ['1080p', 'hd'], [], ['360p', '720p']][i % 4],
}));
const facets = { quality: ['1080p', '720p', 'HD', '360p'], year: ['2020s', '2010s', '2000s', '1990s', '1980s', 'Earlier'], rating: ['5', '6', '7', '8', 'unrated'], language: ['ta', 'hi', 'en', 'unknown'], sources: ['1', '2', '3–4', '5+'], letter: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'] };
for (const [dimension, values] of Object.entries(facets)) {
  const expected = Object.fromEntries(values.map(value => [value, rows.filter(row => dimension === 'quality' ? hasVaultQuality(row, value) : dimension === 'year' ? eraOf(row.year) === value : dimension === 'rating' ? value === 'unrated' ? !row.rating : Number(row.rating) >= Number(value) : dimension === 'language' ? (row.language || 'unknown') === value : dimension === 'sources' ? sourceBucket(row.embedCount) === value : row.letter === value).length]));
  assert.deepEqual(countVaultFacetValues(rows, dimension, values), expected, dimension);
}
console.log('PASS Vault facet counts match the prior algorithm on 5,000 records');
