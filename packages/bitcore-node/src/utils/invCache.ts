/**
 * A cache of recently seen inventory hashes per type, for the p2p workers.
 *
 * Each type keeps a Set, for lookups, and the hashes in the order they were added, for eviction. The oldest hash isn't
 * taken from the Set itself: evicting from the front of a large Set leaves deleted entries there that every later
 * lookup of its first entry has to skip until the Set is rebuilt, which makes a run of evictions cost more and more.
 */
export type InvCache<T extends string | number = string | number> = {
  [type in T]?: { hashes: Set<string>; order: string[]; oldest: number };
};

// consumed slots at the front of `order` that are dropped once they are also half of it
const COMPACT_AT = 1024;

/**
 * Remembers a hash. A hash that is already cached keeps its place in the eviction order.
 * The cache is trimmed before the insert, so a full cache holds one more hash than its limit.
 */
export function cacheInv(cache: InvCache, limits: { [type: string]: number }, type: string | number, hash: string): void {
  let entry = cache[type];
  if (!entry) {
    entry = cache[type] = { hashes: new Set(), order: [], oldest: 0 };
  }
  if (entry.hashes.has(hash)) {
    return;
  }
  if (entry.hashes.size > limits[type]) {
    entry.hashes.delete(entry.order[entry.oldest]);
    entry.order[entry.oldest++] = '';
    if (entry.oldest >= COMPACT_AT && entry.oldest * 2 >= entry.order.length) {
      entry.order = entry.order.slice(entry.oldest);
      entry.oldest = 0;
    }
  }
  entry.hashes.add(hash);
  entry.order.push(hash);
}

export function isCachedInv(cache: InvCache, type: string | number, hash: string): boolean {
  return !!cache[type]?.hashes.has(hash);
}
