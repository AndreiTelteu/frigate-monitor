/**
 * A tiny least-recently-used cache for fetched feed pages.
 *
 * The grid keeps ~20 pages in memory: enough that scrolling back up, flipping a filter on and off,
 * or returning from a detail page re-renders from cache instead of a request. A `Map` preserves
 * insertion order, so the first key is always the least recently used one.
 */
export class LruCache<K, V> {
    readonly capacity: number;

    private readonly entries = new Map<K, V>();

    constructor(capacity: number) {
        if (!Number.isInteger(capacity) || capacity < 1) {
            throw new RangeError(`LruCache capacity must be a positive integer, got ${capacity}`);
        }

        this.capacity = capacity;
    }

    get size(): number {
        return this.entries.size;
    }

    get(key: K): V | undefined {
        const value = this.entries.get(key);

        if (value === undefined) {
            return undefined;
        }

        this.entries.delete(key);
        this.entries.set(key, value);

        return value;
    }

    /** Read without refreshing recency: for scans that must not reorder the cache. */
    peek(key: K): V | undefined {
        return this.entries.get(key);
    }

    has(key: K): boolean {
        return this.entries.has(key);
    }

    set(key: K, value: V): void {
        this.entries.delete(key);
        this.entries.set(key, value);

        while (this.entries.size > this.capacity) {
            const oldest = this.entries.keys().next();

            if (oldest.done) {
                break;
            }

            this.entries.delete(oldest.value);
        }
    }

    keys(): K[] {
        return [...this.entries.keys()];
    }

    clear(): void {
        this.entries.clear();
    }
}
