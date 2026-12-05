import { featuredRank } from '@/lib/live/categories';

/**
 * lib/live/landing.js — which channel /live opens on. Pure, so the choice is
 * testable without a database or a React tree.
 */
export function pickLandingGroup(groups = []) {
  if (!Array.isArray(groups) || !groups.length) return null;
  const tamil = groups.filter((group) => group.tamil);
  const pool = tamil.length ? tamil : groups;
  // The list arrives sorted by featured rank, so the first Tamil card is the
  // best landing choice (Star Vijay, then Sun TV, …).
  return pool.find((group) => featuredRank(group.id) < 2) || pool[0];
}
