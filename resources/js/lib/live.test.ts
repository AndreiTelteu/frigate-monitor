import { describe, expect, it } from 'vitest';

import {
    DEFAULT_LAYOUT,
    LIVE_LAYOUT_STORAGE_KEY,
    MAX_LIVE_STREAMS,
    RECONNECT_STABLE_MS,
    cameraEventsUrl,
    codecWarning,
    fallbackFrameUrl,
    formatReadyMs,
    isH265,
    latestSnapshotUrl,
    layoutClasses,
    mseSocketUrl,
    parseLayout,
    readStoredLayout,
    reconnectPlan,
    retryDelay,
    selectLiveStreams,
    shouldRetry,
    storeLayout,
} from './live';

function storage(initial: Record<string, string> = {}) {
    const entries = new Map(Object.entries(initial));

    return {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => void entries.set(key, value),
        entries,
    };
}

describe('live layout', () => {
    it('accepts only the three known layouts and defaults to 2x2', () => {
        expect(parseLayout('1x1')).toBe('1x1');
        expect(parseLayout('2x2')).toBe('2x2');
        expect(parseLayout('3x3')).toBe('3x3');
        expect(parseLayout('4x4')).toBe(DEFAULT_LAYOUT);
        expect(parseLayout(null)).toBe(DEFAULT_LAYOUT);
    });

    it('reads and writes the preference through storage', () => {
        const fake = storage();

        expect(readStoredLayout(fake)).toBe(DEFAULT_LAYOUT);

        storeLayout(fake, '3x3');

        expect(fake.entries.get(LIVE_LAYOUT_STORAGE_KEY)).toBe('3x3');
        expect(readStoredLayout(fake)).toBe('3x3');
    });

    it('survives a storage that throws or is missing', () => {
        const broken = {
            getItem: () => {
                throw new Error('blocked');
            },
            setItem: () => {
                throw new Error('blocked');
            },
        };

        expect(readStoredLayout(broken)).toBe(DEFAULT_LAYOUT);
        expect(() => storeLayout(broken, '1x1')).not.toThrow();
        expect(readStoredLayout(null)).toBe(DEFAULT_LAYOUT);
        expect(readStoredLayout(storage({ [LIVE_LAYOUT_STORAGE_KEY]: 'bogus' }))).toBe(DEFAULT_LAYOUT);
    });

    it('maps each layout to its column classes', () => {
        expect(layoutClasses('1x1')).toBe('grid-cols-1');
        expect(layoutClasses('2x2')).toContain('md:grid-cols-2');
        expect(layoutClasses('3x3')).toContain('xl:grid-cols-3');
    });
});

describe('max simultaneous streams', () => {
    it('streams everything when four or fewer cameras are visible', () => {
        expect(selectLiveStreams([])).toEqual({ active: [], queued: [] });
        expect(selectLiveStreams(['a', 'b'])).toEqual({ active: ['a', 'b'], queued: [] });

        const four = ['a', 'b', 'c', 'd'];

        expect(selectLiveStreams(four)).toEqual({ active: four, queued: [] });
        expect(MAX_LIVE_STREAMS).toBe(4);
    });

    it('evicts the camera that has been visible longest when a fifth appears', () => {
        const { active, queued } = selectLiveStreams(['a', 'b', 'c', 'd', 'e']);

        expect(active).toEqual(['b', 'c', 'd', 'e']);
        expect(queued).toEqual(['a']);
    });

    it('keeps the newest four as scrolling continues', () => {
        const { active, queued } = selectLiveStreams(['a', 'b', 'c', 'd', 'e', 'f']);

        expect(active).toEqual(['c', 'd', 'e', 'f']);
        expect(queued).toEqual(['a', 'b']);
    });

    it('ignores duplicates and honours a smaller limit', () => {
        expect(selectLiveStreams(['a', 'b', 'a', 'c', 'b'])).toEqual({
            active: ['a', 'b', 'c'],
            queued: [],
        });
        expect(selectLiveStreams(['a', 'b', 'c'], 1)).toEqual({ active: ['c'], queued: ['a', 'b'] });
    });

    it('evicts the least visible tile, not the one that appeared first', () => {
        // 'e' just peeks in at the bottom: it must not take the slot of a tile filling the screen.
        const { active, queued } = selectLiveStreams([
            { camera: 'a', ratio: 1 },
            { camera: 'b', ratio: 1 },
            { camera: 'c', ratio: 1 },
            { camera: 'd', ratio: 1 },
            { camera: 'e', ratio: 0.1 },
        ]);

        expect(active).toEqual(['a', 'b', 'c', 'd']);
        expect(queued).toEqual(['e']);
    });

    it('hands the freed slot to the most visible queued tile when one scrolls out', () => {
        const { active, queued } = selectLiveStreams([
            { camera: 'a', ratio: 0.2 },
            { camera: 'b', ratio: 0.4 },
            { camera: 'c', ratio: 1 },
            { camera: 'd', ratio: 1 },
            { camera: 'e', ratio: 1 },
        ]);

        // 'b' fills more of the screen than 'a', so it streams even though 'a' appeared first.
        expect(active).toEqual(['b', 'c', 'd', 'e']);
        expect(queued).toEqual(['a']);
    });

    it('treats a missing or broken ratio as the least visible tile', () => {
        expect(
            selectLiveStreams(
                [
                    { camera: 'a', ratio: Number.NaN },
                    { camera: 'b', ratio: 1 },
                ],
                1,
            ),
        ).toEqual({ active: ['b'], queued: ['a'] });

        expect(
            selectLiveStreams([
                { camera: 'a', ratio: 1 },
                { camera: 'b', ratio: 1 },
                { camera: 'c', ratio: 1 },
                { camera: 'd', ratio: 1 },
                { camera: 'e', ratio: 0 },
            ]),
        ).toEqual({ active: ['a', 'b', 'c', 'd'], queued: ['e'] });
    });
});

describe('retry backoff', () => {
    it('doubles from one second and caps at thirty', () => {
        expect([0, 1, 2, 3, 4, 5].map((attempt) => retryDelay(attempt, 0.5))).toEqual([
            1_000, 2_000, 4_000, 8_000, 16_000, 30_000,
        ]);
        expect(retryDelay(6, 0.5)).toBe(30_000);
        expect(retryDelay(30, 0.5)).toBe(30_000);
        expect(retryDelay(-1, 0.5)).toBe(1_000);
    });

    it('spreads each delay by twenty percent so tiles do not reconnect in lockstep', () => {
        expect(retryDelay(0, 0)).toBe(800);
        expect(retryDelay(0, 1)).toBe(1_200);
        expect(retryDelay(2, 0)).toBe(3_200);
        expect(retryDelay(2, 1)).toBe(4_800);

        // The jitter never lifts a delay above the cap.
        expect(retryDelay(5, 1)).toBe(30_000);
        expect(retryDelay(9, 1)).toBe(30_000);
    });

    it('stays inside the jitter band for any random value', () => {
        for (let attempt = 0; attempt < 8; attempt += 1) {
            const base = Math.min(1_000 * 2 ** attempt, 30_000);

            for (const random of [0, 0.13, 0.5, 0.87, 1, Number.NaN, -1, 42]) {
                const delay = retryDelay(attempt, random);
                const spread = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0.5;

                expect(delay, `${attempt}/${random}`).toBeGreaterThanOrEqual(
                    Math.round(base * 0.8) - 1,
                );
                expect(delay, `${attempt}/${random}`).toBeLessThanOrEqual(
                    Math.min(Math.round(base * (0.8 + 0.4 * spread)), 30_000),
                );
            }
        }
    });

    it('stops the automatic retries after five failures', () => {
        expect(shouldRetry(1)).toBe(true);
        expect(shouldRetry(5)).toBe(true);
        expect(shouldRetry(6)).toBe(false);
    });
});

describe('socket reconnect plan', () => {
    it('starts a fresh drop at one second and escalates while the stream keeps dying', () => {
        const delays: number[] = [];
        let attempts = 0;

        for (let step = 0; step < 5; step += 1) {
            const plan = reconnectPlan(attempts, 0, 0.5);

            expect(plan).not.toBeNull();
            delays.push(plan!.delay);
            attempts = plan!.attempts;
        }

        expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
        expect(reconnectPlan(attempts, 0, 0.5)).toBeNull();
    });

    it('starts over after a connection that stayed up', () => {
        expect(reconnectPlan(5, RECONNECT_STABLE_MS, 0.5)).toEqual({ attempts: 1, delay: 1_000 });
        expect(reconnectPlan(5, 60_000, 0.5)).toEqual({ attempts: 1, delay: 1_000 });
        expect(reconnectPlan(5, RECONNECT_STABLE_MS - 1, 0.5)).toBeNull();
    });

    it('treats a broken counter as the first attempt', () => {
        expect(reconnectPlan(Number.NaN, Number.NaN, 0.5)).toEqual({ attempts: 1, delay: 1_000 });
    });

    it('jitters every attempt so two tiles never retry together', () => {
        expect(reconnectPlan(0, 0, 0)?.delay).toBe(800);
        expect(reconnectPlan(0, 0, 1)?.delay).toBe(1_200);
        expect(reconnectPlan(2, 0, 0)?.delay).toBe(3_200);
        expect(reconnectPlan(9, 0, 1)).toBeNull();
    });
});

describe('codec detection', () => {
    it('recognises every H.265 spelling go2rtc and MSE use', () => {
        for (const codec of ['h265', 'H265', 'hevc', 'hvc1.1.6.L153.B0', 'hev1.2.4']) {
            expect(isH265(codec), codec).toBe(true);
        }

        for (const codec of ['h264', 'avc1.640029', 'mjpeg', 'opus', '']) {
            expect(isH265(codec), codec).toBe(false);
        }
    });

    it('warns only when the reported stream is H.265 and the browser cannot decode it', () => {
        expect(codecWarning({ video: ['h265'], audio: [], h265: true }, false)).toBe('h265');
        expect(codecWarning({ video: ['hevc'], audio: [], h265: false }, false)).toBe('h265');
        expect(codecWarning({ video: ['h265'], audio: [], h265: true }, true)).toBeNull();
        expect(codecWarning({ video: ['h264'], audio: [], h265: false }, false)).toBeNull();
        expect(codecWarning(null, false)).toBeNull();
        expect(codecWarning(undefined, false)).toBeNull();
        expect(codecWarning({ video: [], audio: [], h265: false }, false)).toBeNull();
    });
});

describe('live urls', () => {
    it('builds the proxied MSE WebSocket from the go2rtc stream name', () => {
        expect(mseSocketUrl('curte')).toBe('/frigate/live/mse/api/ws?src=curte');
        expect(mseSocketUrl('curte sub')).toBe('/frigate/live/mse/api/ws?src=curte%20sub');
    });

    it('builds the latest snapshot, optionally cache-busted', () => {
        expect(latestSnapshotUrl('curte')).toBe('/frigate/api/curte/latest.webp');
        expect(fallbackFrameUrl('curte', 7)).toBe(
            '/frigate/api/curte/latest.webp?height=360&ts=7',
        );
        expect(fallbackFrameUrl('curte', 2, 720)).toBe(
            '/frigate/api/curte/latest.webp?height=720&ts=2',
        );
    });

    it('points "last event" at the camera feed, newest first', () => {
        expect(cameraEventsUrl('curte')).toBe('/events?cameras=curte');
        expect(cameraEventsUrl('front gate')).toBe('/events?cameras=front%20gate');
    });

    it('formats the time to first frame', () => {
        expect(formatReadyMs(840)).toBe('840 ms');
        expect(formatReadyMs(1_240)).toBe('1.2 s');
    });
});
