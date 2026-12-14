/* Bounded LRU cache helpers for in-memory frontend caches.
 *
 * Used for per-photo metadata (detailById, facesByPath, loadedPaths) so long
 * culling sessions over 20k+ photo libraries never grow JS heap unboundedly.
 */

export function lruSetRecord<V>(
  prev: Record<string, V>,
  key: string,
  value: V,
  maxEntries: number,
): Record<string, V> {
  const next: Record<string, V> = {};
  const keys = Object.keys(prev);
  // Keep only the newest (maxEntries - 1) existing keys, excluding `key` so it
  // moves to the end (most recently used).
  const keep: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== key) keep.push(k);
  }
  const drop = Math.max(0, keep.length - Math.max(0, maxEntries - 1));
  for (let i = drop; i < keep.length; i++) {
    const k = keep[i];
    next[k] = prev[k];
  }
  if (maxEntries > 0) next[key] = value;
  return next;
}

export class BoundedSet<T> {
  private readonly set = new Set<T>();
  private readonly max: number;

  constructor(maxEntries: number) {
    this.max = Math.max(1, maxEntries);
  }

  has(item: T): boolean {
    return this.set.has(item);
  }

  add(item: T): void {
    if (this.set.has(item)) {
      this.set.delete(item);
    } else if (this.set.size >= this.max) {
      const oldest = this.set.values().next().value;
      if (oldest !== undefined) this.set.delete(oldest);
    }
    this.set.add(item);
  }

  get size(): number {
    return this.set.size;
  }

  clear(): void {
    this.set.clear();
  }
}
