import { hasVaultQuality } from './vaultSummary.js';

export function eraOf(year) { return year >= 2020 ? '2020s' : year >= 2010 ? '2010s' : year >= 2000 ? '2000s' : year >= 1990 ? '1990s' : year >= 1980 ? '1980s' : year > 0 ? 'Earlier' : ''; }
export function sourceBucket(count) { return count <= 1 ? '1' : count === 2 ? '2' : count <= 4 ? '3–4' : '5+'; }

/** Count a facet in one pass, including multi-quality and cumulative ratings. */
export function countVaultFacetValues(rows, dimension, values) {
  const counts = Object.fromEntries(values.map(value => [value, 0]));
  const add = value => { if (Object.prototype.hasOwnProperty.call(counts, value)) counts[value] += 1; };
  for (const movie of rows) {
    if (dimension === 'quality') {
      for (const value of values) if (hasVaultQuality(movie, value)) add(value);
    } else if (dimension === 'rating') {
      if (!movie.rating) add('unrated');
      for (const value of values) if (value !== 'unrated' && Number(movie.rating) >= Number(value)) add(value);
    } else if (dimension === 'year') add(eraOf(movie.year));
    else if (dimension === 'sources') add(sourceBucket(movie.embedCount));
    else if (dimension === 'language') add(movie.language || 'unknown');
    else if (dimension === 'letter') add(movie.letter);
  }
  return counts;
}
