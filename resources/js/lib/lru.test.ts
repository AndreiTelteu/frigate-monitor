import { describe, expect, it } from 'vitest';

import { LruCache } from './lru';

describe('LruCache', () => {
    it('evicts the least recently used entry once it is over capacity', () => {
        const cache = new LruCache<string, number>(2);

        cache.set('a', 1);
        cache.set('b', 2);
        cache.set('c', 3);

        expect(cache.size).toBe(2);
        expect(cache.get('a')).toBeUndefined();
        expect(cache.get('b')).toBe(2);
        expect(cache.get('c')).toBe(3);
        expect(cache.keys()).toEqual(['b', 'c']);
    });

    it('refreshes recency on read, so a page scrolled back to survives', () => {
        const cache = new LruCache<string, number>(2);

        cache.set('a', 1);
        cache.set('b', 2);
        expect(cache.get('a')).toBe(1);

        cache.set('c', 3);

        expect(cache.get('b')).toBeUndefined();
        expect(cache.get('a')).toBe(1);
        expect(cache.keys()).toEqual(['c', 'a']);
    });

    it('moves a re-set key to the newest position instead of duplicating it', () => {
        const cache = new LruCache<string, number>(3);

        cache.set('a', 1);
        cache.set('b', 2);
        cache.set('a', 10);

        expect(cache.size).toBe(2);
        expect(cache.keys()).toEqual(['b', 'a']);
        expect(cache.get('a')).toBe(10);
    });

    it('rejects a capacity that cannot hold a page', () => {
        expect(() => new LruCache(0)).toThrow(RangeError);
        expect(() => new LruCache(1.5)).toThrow(RangeError);
    });

    it('can be cleared', () => {
        const cache = new LruCache<string, number>(2);

        cache.set('a', 1);
        cache.clear();

        expect(cache.size).toBe(0);
        expect(cache.has('a')).toBe(false);
    });
});
