// Choose once for the current queue so shuffle can prefetch the same track it plays.
export function chooseUpcoming(queue, currentKey, keyOf, { shuffle = false, repeat = 'off', random = Math.random } = {}) {
  if (!queue.length) return null;
  const index = Math.max(0, queue.findIndex(track => keyOf(track) === currentKey));
  if (shuffle && queue.length > 1) {
    const candidates = queue.filter(track => keyOf(track) !== currentKey);
    return candidates.length ? candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))] : null;
  }
  return queue[index + 1] || (repeat === 'all' ? queue[0] : null);
}
