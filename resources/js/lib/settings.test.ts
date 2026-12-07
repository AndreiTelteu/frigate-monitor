import { describe, expect, it } from 'vitest';

import {
    DEFAULT_CAMERA_STORAGE_KEY,
    DEFAULT_HOVER_PREVIEW,
    DEFAULT_MUTED,
    HOVER_PREVIEW_STORAGE_KEY,
    MUTED_STORAGE_KEY,
    parseDefaultCamera,
    readDefaultCamera,
    readHoverPreview,
    readMuted,
    readPreferences,
    resetPreferences,
    storeDefaultCamera,
    storeHoverPreview,
    storeLayoutPreference,
    storeModePreference,
    storeMuted,
    storeRatePreference,
} from './settings';
import { LIVE_LAYOUT_STORAGE_KEY } from './live';
import { PLAYBACK_MODE_STORAGE_KEY, PLAYBACK_RATE_STORAGE_KEY } from '../components/player/modes';

function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));

    return {
        data,
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
        removeItem: (key: string) => {
            data.delete(key);
        },
    };
}

describe('settings preferences', () => {
    it('defaults to the documented choices on a fresh browser', () => {
        const preferences = readPreferences(memoryStorage(), ['curte']);

        expect(preferences).toEqual({
            layout: '2x2',
            mode: 'continuous',
            rate: 1,
            muted: DEFAULT_MUTED,
            defaultCamera: null,
            hoverPreview: DEFAULT_HOVER_PREVIEW,
        });
    });

    it('writes the same keys the live view and the player already read', () => {
        const storage = memoryStorage();

        storeLayoutPreference(storage, '3x3');
        storeModePreference(storage, 'continuous');
        storeRatePreference(storage, 2);

        expect(storage.data.get(LIVE_LAYOUT_STORAGE_KEY)).toBe('3x3');
        expect(storage.data.get(PLAYBACK_MODE_STORAGE_KEY)).toBe('continuous');
        expect(storage.data.get(PLAYBACK_RATE_STORAGE_KEY)).toBe('2');
    });

    it('round-trips every preference through storage', () => {
        const storage = memoryStorage();

        storeLayoutPreference(storage, '1x1');
        storeModePreference(storage, 'loop');
        storeRatePreference(storage, 4);
        storeMuted(storage, true);
        storeDefaultCamera(storage, 'curte');
        storeHoverPreview(storage, true);

        expect(readPreferences(storage, ['curte', 'gradina'])).toEqual({
            layout: '1x1',
            mode: 'loop',
            rate: 4,
            muted: true,
            defaultCamera: 'curte',
            hoverPreview: true,
        });
    });

    it('clamps the rate and rejects choices this build does not offer', () => {
        const storage = memoryStorage({
            [PLAYBACK_RATE_STORAGE_KEY]: '99',
            [LIVE_LAYOUT_STORAGE_KEY]: '7x7',
            [PLAYBACK_MODE_STORAGE_KEY]: 'scrub',
        });

        const preferences = readPreferences(storage, []);

        expect(preferences.rate).toBe(4);
        expect(preferences.layout).toBe('2x2');
        expect(preferences.mode).toBe('continuous');
    });

    it('drops a default camera that no longer exists', () => {
        const storage = memoryStorage({ [DEFAULT_CAMERA_STORAGE_KEY]: 'attic' });

        expect(readDefaultCamera(storage, ['curte'])).toBeNull();
        expect(parseDefaultCamera('curte', ['curte'])).toBe('curte');
        expect(parseDefaultCamera(' curte ', ['curte'])).toBe('curte');
        expect(parseDefaultCamera('', ['curte'])).toBeNull();
        expect(parseDefaultCamera(null, ['curte'])).toBeNull();
    });

    it('clears the stored camera instead of writing an empty name', () => {
        const storage = memoryStorage({ [DEFAULT_CAMERA_STORAGE_KEY]: 'curte' });

        storeDefaultCamera(storage, null);

        expect(storage.data.has(DEFAULT_CAMERA_STORAGE_KEY)).toBe(false);
    });

    it('reads flags only from the values a checkbox or an older build may write', () => {
        for (const truthy of ['1', 'true', 'on', 'yes', 'TRUE']) {
            const storage = memoryStorage({ [MUTED_STORAGE_KEY]: truthy });
            expect(readMuted(storage)).toBe(true);
        }

        for (const falsy of ['0', 'false', 'off', 'no', '']) {
            const storage = memoryStorage({ [MUTED_STORAGE_KEY]: falsy });
            expect(readMuted(storage)).toBe(false);
        }

        expect(readHoverPreview(memoryStorage())).toBe(false);
        expect(readHoverPreview(memoryStorage({ [HOVER_PREVIEW_STORAGE_KEY]: 'on' }))).toBe(true);
    });

    it('resets every preference back to its default', () => {
        const storage = memoryStorage();

        storeLayoutPreference(storage, '3x3');
        storeModePreference(storage, 'loop');
        storeRatePreference(storage, 4);
        storeMuted(storage, true);
        storeDefaultCamera(storage, 'curte');
        storeHoverPreview(storage, true);

        resetPreferences(storage);

        expect(storage.data.size).toBe(0);
        expect(readPreferences(storage, ['curte'])).toEqual({
            layout: '2x2',
            mode: 'continuous',
            rate: 1,
            muted: false,
            defaultCamera: null,
            hoverPreview: false,
        });
    });

    it('treats a missing or blocked storage as a missing preference, not an error', () => {
        expect(readPreferences(undefined, [])).toMatchObject({ layout: '2x2', muted: false });

        const blockedRead = {
            getItem: () => {
                throw new Error('blocked');
            },
        };
        expect(readMuted(blockedRead)).toBe(false);
        expect(readHoverPreview(blockedRead)).toBe(false);
        expect(readDefaultCamera(blockedRead, ['curte'])).toBeNull();

        const blockedWrite = {
            setItem: () => {
                throw new Error('blocked');
            },
            removeItem: () => {
                throw new Error('blocked');
            },
        };

        expect(() => storeMuted(blockedWrite, true)).not.toThrow();
        expect(() => storeHoverPreview(blockedWrite, true)).not.toThrow();
        expect(() => storeDefaultCamera(blockedWrite, 'curte')).not.toThrow();
        expect(() => storeDefaultCamera(blockedWrite, null)).not.toThrow();
        expect(() => resetPreferences(blockedWrite)).not.toThrow();
    });
});
