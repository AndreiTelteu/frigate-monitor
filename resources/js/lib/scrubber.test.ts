/**
 * The scrubber's policy, tested without a DOM: the queue's concurrency ceiling, its priority and
 * abort behaviour, the 404 fallback, the LRU, and the labels a reviewer reads while scrubbing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    MAX_CONCURRENT_SNAPSHOTS,
    SNAPSHOT_CACHE_SIZE,
    SNAPSHOT_HEIGHT,
    SnapshotError,
    ThumbnailQueue,
    boundaryLabel,
    formatClock,
    formatSigned,
    isAbortError,
    isRecorded,
    manifestSeconds,
    nearestMarker,
    snapshotBucket,
    snapshotUrl,
    whenIdle,
    type SnapshotLoader,
} from './scrubber';
import type { TimelineClip } from './vod';

const CLIPS: TimelineClip[] = [
    { start_time: 1_000, end_time: 1_040, duration: 40_000 },
    { start_time: 1_060, end_time: 1_100, duration: 40_000 },
];

const MARKERS = [
    { id: 'a', start_time: 1_000, end_time: 1_020 },
    { id: 'b', start_time: 1_080, end_time: 1_100 },
];

/** Lets every pending microtask (and the queue's own `.finally` chain) run. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A loader whose promises the test resolves by hand, one call at a time. */
function manualLoader() {
    const calls: Array<{
        url: string;
        signal: AbortSignal;
        succeed: () => void;
        fail: (error: unknown) => void;
    }> = [];

    const loader: SnapshotLoader = (url, signal) => {
        return new Promise<Blob>((resolve, reject) => {
            calls.push({
                url,
                signal,
                succeed: () => resolve(new Blob(['frame'])),
                fail: reject,
            });

            signal.addEventListener('abort', () => {
                const error = new Error('aborted');
                error.name = 'AbortError';
                reject(error);
            });
        });
    };

    return { loader, calls };
}

/** A loader that answers immediately, for the cache and fallback tests. */
function instantLoader(status = 200) {
    const calls: string[] = [];

    const loader: SnapshotLoader = (url, signal) => {
        calls.push(url);

        if (status === 200) {
            return Promise.resolve(new Blob(['frame']));
        }

        void signal;

        return Promise.reject(new SnapshotError(status));
    };

    return { loader, calls };
}

async function abortReason(promise: Promise<unknown>): Promise<unknown> {
    try {
        await promise;
    } catch (error) {
        return error;
    }

    throw new Error('expected the request to be aborted, but it resolved');
}

let objectUrls = 0;

beforeEach(() => {
    objectUrls = 0;

    URL.createObjectURL = vi.fn(() => {
        objectUrls += 1;

        return `blob:frame-${objectUrls}`;
    });
    URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('snapshotUrl', () => {
    it('asks the Frigate build for a small frame at a whole second', () => {
        expect(snapshotUrl('curte', 1_796_379_546.803)).toBe(
            `/frigate/api/curte/recordings/1796379547/snapshot.jpg?height=${SNAPSHOT_HEIGHT}`,
        );
        expect(SNAPSHOT_HEIGHT).toBe(160);
    });

    it('buckets to the nearest second, so a drag inside one second is one request', () => {
        expect(snapshotBucket(1_000.2)).toBe(1_000);
        expect(snapshotBucket(1_000.7)).toBe(1_001);
        expect(snapshotUrl('curte', 1_000.2)).toBe(snapshotUrl('curte', 1_000.4));
    });

    it('never builds a URL without a camera or a finite time', () => {
        expect(snapshotUrl('  ', 1_000)).toBe('');
        expect(snapshotUrl('curte', Number.NaN)).toBe('');
    });

    it('keeps the camera a single path segment', () => {
        expect(snapshotUrl('a/b', 1_000)).toBe(
            '/frigate/api/a%2Fb/recordings/1000/snapshot.jpg?height=160',
        );
    });
});

describe('timeline helpers', () => {
    it('maps the manifest to seconds and knows when a time is recorded', () => {
        expect(manifestSeconds(CLIPS)).toBe(80);
        expect(manifestSeconds([])).toBe(0);

        expect(isRecorded(CLIPS, 1_020)).toBe(true);
        expect(isRecorded(CLIPS, 1_050)).toBe(false);
        expect(isRecorded(CLIPS, 1_100)).toBe(false);
        expect(isRecorded(CLIPS, Number.NaN)).toBe(false);
    });

    it('ignores a clip the planner skipped', () => {
        const skipped: TimelineClip[] = [
            { start_time: 1_000, end_time: 1_020, duration: 0 },
            { start_time: 1_020, end_time: 1_040, duration: 20_000 },
        ];

        expect(isRecorded(skipped, 1_010)).toBe(false);
        expect(manifestSeconds(skipped)).toBe(20);
    });

    it('finds the event closest to a time, preferring the one that contains it', () => {
        expect(nearestMarker(MARKERS, 1_010)?.id).toBe('a');
        expect(nearestMarker(MARKERS, 1_085)?.id).toBe('b');
        expect(nearestMarker(MARKERS, 1_090)?.id).toBe('b');
        expect(nearestMarker(MARKERS, 1_040)?.id).toBe('a');
        expect(nearestMarker([], 1_000)).toBeNull();
        expect(nearestMarker(MARKERS, Number.NaN)).toBeNull();
    });

    it('treats an open event as ending where it starts', () => {
        const open = [{ id: 'open', start_time: 1_000, end_time: null }];

        expect(nearestMarker(open, 1_012)?.id).toBe('open');
    });
});

describe('formatSigned', () => {
    it('writes a real minus sign and a plus sign', () => {
        expect(formatSigned(-12)).toBe('\u221212 s');
        expect(formatSigned(37)).toBe('+37 s');
        expect(formatSigned(-12.4)).toBe('\u221212 s');
        expect(formatSigned(0)).toBe('+0 s');
        expect(formatSigned(-0.2)).toBe('+0 s');
    });
});

describe('boundaryLabel', () => {
    it('brackets the event the playhead is inside', () => {
        expect(boundaryLabel(1_008, MARKERS)).toBe('\u22128 s / +12 s');
    });

    it('brackets the hole between two events', () => {
        expect(boundaryLabel(1_050, MARKERS)).toBe('\u221230 s / +30 s');
        expect(boundaryLabel(1_042, MARKERS)).toBe('\u221222 s / +38 s');
    });

    it('has one number at the edges of the range', () => {
        expect(boundaryLabel(990, MARKERS)).toBe('+10 s');
        expect(boundaryLabel(1_120, MARKERS)).toBe('\u221220 s');
        expect(boundaryLabel(1_050, [])).toBeNull();
    });

    it('collapses a playhead sitting exactly on a boundary', () => {
        expect(boundaryLabel(1_020, MARKERS)).toBe('+0 s');
    });

    it('reads an open event as a single delta', () => {
        const open = [{ id: 'open', start_time: 1_000, end_time: null }];

        expect(boundaryLabel(1_012, open)).toBe('\u221212 s');
    });
});

describe('formatClock', () => {
    it('is HH:MM:SS in the local timezone, including midnight', () => {
        const midnight = new Date(2026, 0, 1, 0, 0, 0);

        expect(formatClock(midnight.getTime() / 1000)).toBe('00:00:00');
        expect(formatClock(1_796_379_546)).toMatch(/^\d{2}:\d{2}:\d{2}$/);
        expect(formatClock(Number.NaN)).toBe('--:--:--');
    });
});

describe('ThumbnailQueue', () => {
    it('hands back the closest cached frame of the same camera', async () => {
        const loader = vi.fn(async () => new Blob(['x']));
        const queue = new ThumbnailQueue({ loader });

        expect(queue.nearest('curte', 1_050)).toBeNull();

        const near = await queue.get('curte', 1_040, 'current');
        await queue.get('curte', 1_100, 'current');
        await queue.get('other', 1_051, 'current');

        expect(queue.nearest('curte', 1_050)).toBe(near);
        expect(queue.nearest('missing', 1_050)).toBeNull();
    });

    it('never runs more than two requests at once and drains the rest', async () => {
        const { loader, calls } = manualLoader();
        const queue = new ThumbnailQueue({ loader });

        const pending = [0, 1, 2, 3, 4].map((step) => queue.get('curte', 1_000 + step, 'idle'));

        expect(MAX_CONCURRENT_SNAPSHOTS).toBe(2);
        expect(queue.concurrency).toBe(2);
        expect(calls).toHaveLength(2);

        calls[0].succeed();
        await flush();

        expect(calls).toHaveLength(3);

        calls[1].succeed();
        await flush();

        expect(calls).toHaveLength(4);

        calls[2].succeed();
        await flush();

        expect(calls).toHaveLength(5);

        calls[3].succeed();
        calls[4].succeed();
        await Promise.all(pending);

        expect(queue.size).toBe(5);
    });

    it('lets a drag jump ahead of the idle prefetches', async () => {
        const { loader, calls } = manualLoader();
        const queue = new ThumbnailQueue({ loader });

        void queue.get('curte', 1_000, 'idle').catch(() => undefined);
        void queue.get('curte', 1_001, 'idle').catch(() => undefined);

        // Both slots are busy with prefetch, so the drag has to wait for a slot — but it also
        // makes the prefetches pointless, so they are aborted instead of being waited for.
        const dragged = queue.get('curte', 1_020, 'current');

        expect(calls[0].signal.aborted).toBe(true);
        expect(calls[1].signal.aborted).toBe(true);

        await flush();

        expect(calls).toHaveLength(3);
        expect(calls[2].url).toContain('/recordings/1020/');

        calls[2].succeed();
        await expect(dragged).resolves.toMatchObject({ fallback: false });
    });

    it('aborts an in-flight request the pointer has left', async () => {
        const { loader, calls } = manualLoader();
        const queue = new ThumbnailQueue({ loader });

        const first = queue.get('curte', 1_000, 'current');
        const second = queue.get('curte', 1_100, 'current');

        expect(isAbortError(await abortReason(first))).toBe(true);
        expect(calls[0].signal.aborted).toBe(true);

        await flush();

        expect(calls).toHaveLength(2);
        expect(calls[1].url).toContain('/recordings/1100/');
        expect(calls[1].signal.aborted).toBe(false);

        calls[1].succeed();
        await expect(second).resolves.toMatchObject({ fallback: false });
    });

    it('drops a queued position a newer drag has already passed', async () => {
        const { loader, calls } = manualLoader();
        const queue = new ThumbnailQueue({ loader });

        void queue.get('curte', 900, 'idle').catch(() => undefined);
        void queue.get('curte', 901, 'idle').catch(() => undefined);

        const stale = queue.get('curte', 902, 'current');
        const fresh = queue.get('curte', 903, 'current');

        expect(isAbortError(await abortReason(stale))).toBe(true);

        await flush();

        expect(calls).toHaveLength(3);
        expect(calls[2].url).toContain('/recordings/903/');

        calls[2].succeed();
        await expect(fresh).resolves.toMatchObject({ fallback: false });
    });

    it('asks once for a second, even when two callers want it', async () => {
        const { loader, calls } = instantLoader();
        const queue = new ThumbnailQueue({ loader });

        const first = queue.get('curte', 1_000.1);
        const second = queue.get('curte', 1_000.4);

        await expect(first).resolves.toBe(await second);
        expect(calls).toHaveLength(1);
    });

    it('evicts the least recently used frame and revokes its object URL', async () => {
        const { loader } = instantLoader();
        const queue = new ThumbnailQueue({ loader, capacity: 3 });

        for (let step = 0; step < 3; step += 1) {
            await queue.get('curte', 1_000 + step);
        }

        // Touch the oldest, so 1001 becomes the eviction candidate.
        await queue.get('curte', 1_000);
        await queue.get('curte', 1_003);

        expect(queue.size).toBe(3);
        expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

        await queue.get('curte', 1_001);
        expect(URL.createObjectURL).toHaveBeenCalledTimes(5);
        expect(SNAPSHOT_CACHE_SIZE).toBe(300);
    });

    it('never exceeds its capacity', async () => {
        const { loader } = instantLoader();
        const queue = new ThumbnailQueue({ loader, capacity: 2 });

        for (let step = 0; step < 5; step += 1) {
            await queue.get('curte', 2_000 + step);
        }

        expect(queue.size).toBe(2);
    });

    it('shows the nearest event thumbnail when a frame has expired', async () => {
        const { loader, calls } = instantLoader(404);
        const queue = new ThumbnailQueue({ loader });
        queue.setFallback('/frigate/api/events/a/thumbnail.webp');

        const snapshot = await queue.get('curte', 1_050, 'current');

        expect(snapshot).toMatchObject({
            url: '/frigate/api/events/a/thumbnail.webp',
            fallback: true,
        });
        expect(snapshot.revoke).toBeUndefined();

        // The hole is remembered: dragging back over it costs nothing.
        await expect(queue.get('curte', 1_050, 'current')).resolves.toBe(snapshot);
        expect(calls).toHaveLength(1);
    });

    it('treats a 500 as an expired recording too', async () => {
        const { loader } = instantLoader(500);
        const queue = new ThumbnailQueue({ loader });
        queue.setFallback('/frigate/api/events/a/thumbnail.webp');

        await expect(queue.get('curte', 1_050)).resolves.toMatchObject({ fallback: true });
    });

    it('surfaces a client error that has no fallback', async () => {
        const { loader } = instantLoader(400);
        const queue = new ThumbnailQueue({ loader });

        await expect(queue.get('curte', 1_050)).rejects.toBeInstanceOf(SnapshotError);
    });

    it('rejects a snapshot without a camera instead of building a broken URL', async () => {
        const { loader, calls } = instantLoader();
        const queue = new ThumbnailQueue({ loader });

        await expect(queue.get('  ', 1_000)).rejects.toThrow(/camera/);
        expect(calls).toHaveLength(0);
    });

    it('aborts everything on dispose', async () => {
        const { loader, calls } = manualLoader();
        const queue = new ThumbnailQueue({ loader });

        const running = queue.get('curte', 1_000, 'current');
        const waiting = queue.get('curte', 1_001, 'idle');

        queue.dispose();

        expect(isAbortError(await abortReason(running))).toBe(true);
        expect(isAbortError(await abortReason(waiting))).toBe(true);
        expect(calls[0].signal.aborted).toBe(true);
        expect(queue.size).toBe(0);
    });
});

describe('whenIdle', () => {
    it('falls back to a timer when the browser has no requestIdleCallback', () => {
        vi.useFakeTimers();
        const work = vi.fn();

        const cancel = whenIdle(work, 500);

        vi.advanceTimersByTime(499);
        expect(work).not.toHaveBeenCalled();

        cancel();
        vi.advanceTimersByTime(10);
        expect(work).not.toHaveBeenCalled();
    });
});
