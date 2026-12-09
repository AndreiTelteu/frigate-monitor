import { describe, expect, it } from 'vitest';

import { SYNC_INTERVAL_MS, applicationServerKey, syncDue } from './push';

describe('applicationServerKey', () => {
    it('decodes the unpadded base64url the server prints', () => {
        // 0xfb 0xff 0xfe uses both url-safe characters, `-` and `_`.
        expect(Array.from(applicationServerKey('-__-'))).toEqual([0xfb, 0xff, 0xfe]);
    });

    it('restores the padding a 65-byte key loses', () => {
        const key = btoa(String.fromCharCode(...new Array<number>(65).fill(4)))
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '');

        expect(applicationServerKey(key)).toHaveLength(65);
    });
});

describe('syncDue', () => {
    it('syncs a device that has never synced', () => {
        expect(syncDue(null, 1_000)).toBe(true);
    });

    it('waits a day between syncs', () => {
        expect(syncDue(1_000, 1_000 + SYNC_INTERVAL_MS - 1)).toBe(false);
        expect(syncDue(1_000, 1_000 + SYNC_INTERVAL_MS)).toBe(true);
    });
});
