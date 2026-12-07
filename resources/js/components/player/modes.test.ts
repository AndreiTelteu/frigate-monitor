import { describe, expect, it } from 'vitest';

import {
    DEFAULT_MODE,
    PLAYBACK_MODES,
    PLAYBACK_RATES,
    clampPlaybackRate,
    eventAtTime,
    mediaEndAction,
    modeActionAt,
    nextRecordedEvent,
    parsePlaybackMode,
    readStoredMode,
    readStoredRate,
    storeMode,
    storeRate,
} from './modes';

const EVENT = { start_time: 100, end_time: 130 };

function memoryStorage(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));

    return {
        data,
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => {
            data.set(key, value);
        },
    };
}

describe('playback modes', () => {
    it('offers the four review modes and the five speeds', () => {
        expect(PLAYBACK_MODES).toEqual(['single', 'review', 'continuous', 'loop']);
        expect(PLAYBACK_RATES).toEqual([0.5, 1, 1.5, 2, 4]);
    });

    it('parses only the known modes and falls back to the default', () => {
        for (const mode of PLAYBACK_MODES) {
            expect(parsePlaybackMode(mode)).toBe(mode);
        }

        expect(parsePlaybackMode('fast-scrub')).toBe(DEFAULT_MODE);
        expect(parsePlaybackMode(null)).toBe(DEFAULT_MODE);
        expect(parsePlaybackMode(undefined)).toBe(DEFAULT_MODE);
    });

    it('persists the mode through localStorage, tolerating a missing or blocked store', () => {
        const storage = memoryStorage();

        expect(readStoredMode(storage)).toBe(DEFAULT_MODE);

        storeMode(storage, 'loop');
        expect(storage.data.get('frigate-monitor.player.mode')).toBe('loop');
        expect(readStoredMode(storage)).toBe('loop');

        expect(readStoredMode(undefined)).toBe(DEFAULT_MODE);
        expect(readStoredMode({
            getItem: () => {
                throw new Error('blocked');
            },
        })).toBe(DEFAULT_MODE);
        expect(() =>
            storeMode(
                {
                    setItem: () => {
                        throw new Error('blocked');
                    },
                },
                'single',
            ),
        ).not.toThrow();
    });

    it('clamps the speed into 0.5–4× and treats a non-number as 1×', () => {
        expect(clampPlaybackRate(0.1)).toBe(0.5);
        expect(clampPlaybackRate(0.5)).toBe(0.5);
        expect(clampPlaybackRate(1.25)).toBe(1.25);
        expect(clampPlaybackRate(4)).toBe(4);
        expect(clampPlaybackRate(12)).toBe(4);
        expect(clampPlaybackRate(0)).toBe(1);
        expect(clampPlaybackRate(-2)).toBe(1);
        expect(clampPlaybackRate('1.5')).toBe(1.5);
        expect(clampPlaybackRate(Number.NaN)).toBe(1);
        expect(clampPlaybackRate(undefined)).toBe(1);
    });

    it('persists the speed and reads back a clamped value', () => {
        const storage = memoryStorage();

        expect(readStoredRate(storage)).toBe(1);

        storeRate(storage, 2);
        expect(storage.data.get('frigate-monitor.player.rate')).toBe('2');
        expect(readStoredRate(storage)).toBe(2);

        storage.setItem('frigate-monitor.player.rate', '9');
        expect(readStoredRate(storage)).toBe(4);

        storage.setItem('frigate-monitor.player.rate', 'nonsense');
        expect(readStoredRate(storage)).toBe(1);
    });
});

describe('modeActionAt', () => {
    it('review jumps at end + 2 s even when a coarse timeupdate skipped the threshold', () => {
        expect(
            modeActionAt({ mode: 'review', current: 131.9, previous: 120, event: EVENT }),
        ).toEqual({ kind: 'none' });

        expect(
            modeActionAt({ mode: 'review', current: 132, previous: 120, event: EVENT }),
        ).toEqual({ kind: 'next-event' });

        // A long gap between samples must not hide the event boundary.
        expect(
            modeActionAt({ mode: 'review', current: 500, previous: 100, event: EVENT }),
        ).toEqual({ kind: 'next-event' });
    });

    it('review leaves an event that has not ended yet alone', () => {
        expect(
            modeActionAt({
                mode: 'review',
                current: 999,
                previous: 100,
                event: { start_time: 100, end_time: null },
            }),
        ).toEqual({ kind: 'none' });
    });

    it('single pauses only when the playhead crosses the end', () => {
        expect(
            modeActionAt({ mode: 'single', current: 129.9, previous: 120, event: EVENT }),
        ).toEqual({ kind: 'none' });

        expect(
            modeActionAt({ mode: 'single', current: 130, previous: 129.9, event: EVENT }),
        ).toEqual({ kind: 'pause' });

        // Already past the end (a seek): do not stop the reviewer again on every sample.
        expect(
            modeActionAt({ mode: 'single', current: 190, previous: 180, event: EVENT }),
        ).toEqual({ kind: 'none' });
    });

    it('loop replays from the event start when the playhead crosses the end', () => {
        expect(
            modeActionAt({ mode: 'loop', current: 130, previous: 129, event: EVENT }),
        ).toEqual({ kind: 'replay', at: 100 });

        expect(
            modeActionAt({ mode: 'loop', current: 129, previous: 120, event: EVENT }),
        ).toEqual({ kind: 'none' });
    });

    it('continuous never acts on an event boundary', () => {
        expect(
            modeActionAt({ mode: 'continuous', current: 5_000, previous: 100, event: EVENT }),
        ).toEqual({ kind: 'none' });
    });

    it('ignores non-finite positions and a missing end', () => {
        expect(
            modeActionAt({ mode: 'review', current: Number.NaN, previous: 120, event: EVENT }),
        ).toEqual({ kind: 'none' });

        expect(
            modeActionAt({
                mode: 'single',
                current: 200,
                previous: 100,
                event: { start_time: 100, end_time: null },
            }),
        ).toEqual({ kind: 'none' });
    });
});

describe('mediaEndAction', () => {
    it('maps the end of the media element to each mode', () => {
        expect(mediaEndAction('single')).toEqual({ kind: 'pause' });
        expect(mediaEndAction('review')).toEqual({ kind: 'next-event' });
        expect(mediaEndAction('loop', EVENT)).toEqual({ kind: 'replay', at: 100 });
        expect(mediaEndAction('loop')).toEqual({ kind: 'pause' });
        expect(mediaEndAction('continuous')).toEqual({ kind: 'none' });
    });
});

describe('eventAtTime', () => {
    const markers = [
        { id: 'a', start_time: 0, end_time: 10 },
        { id: 'b', start_time: 30, end_time: 40 },
        { id: 'c', start_time: 70, end_time: 80 },
    ];

    it('returns the event under the playhead', () => {
        expect(eventAtTime(markers, 5)?.id).toBe('a');
        expect(eventAtTime(markers, 30)?.id).toBe('b');
        expect(eventAtTime(markers, 79.9)?.id).toBe('c');
    });

    it('keeps the event behind a recording hole, whose end the mode acts on', () => {
        expect(eventAtTime(markers, 20)?.id).toBe('a');
        expect(eventAtTime(markers, 60)?.id).toBe('b');
    });

    it('returns null before the first event and for a non-finite time', () => {
        expect(eventAtTime(markers, -5)).toBeNull();
        expect(eventAtTime(markers, Number.NaN)).toBeNull();
        expect(eventAtTime([], 10)).toBeNull();
    });
});

describe('nextRecordedEvent', () => {
    const markers = [
        { id: 'a', start_time: 0, end_time: 10 },
        { id: 'b', start_time: 30, end_time: 40 },
        { id: 'c', start_time: 70, end_time: 80 },
        { id: 'd', start_time: 100, end_time: 110 },
    ];

    it('returns the next event inside the loaded range', () => {
        expect(nextRecordedEvent(markers, [{ start: 0, end: 60 }], 'a')).toEqual({
            event: markers[1],
            rangeIndex: 0,
        });
    });

    it('skips an event that sits in a recording hole instead of asking for its segment', () => {
        const ranges = [
            { start: 0, end: 60 },
            { start: 95, end: 120 },
        ];

        // `c` at 70–80 has no range at all: review must land on `d`, not stop on `c`.
        expect(nextRecordedEvent(markers, ranges, 'b')).toEqual({
            event: markers[3],
            rangeIndex: 1,
        });
    });

    it('returns null after the last event and for an unknown current event', () => {
        expect(nextRecordedEvent(markers, [{ start: 0, end: 200 }], 'd')).toBeNull();
        expect(nextRecordedEvent(markers, [{ start: 0, end: 200 }], 'missing')).toBeNull();
    });
});
