/**
 * The scrubber's contracts: snapshot URLs, the bounded thumbnail queue, and the time labels.
 *
 * Every historical frame costs the NVR one ffmpeg run (`docs/frigate-api.md` §3), so a drag is
 * translated into as few requests as possible: one bucket per whole second, a 120 ms debounce, two
 * concurrent requests, and an LRU of 300 images. A request that a newer pointer position made
 * pointless is aborted instead of awaited, and the queue never grows past the pointer's last
 * position.
 *
 * The module is framework-free: `components/player/Scrubber` owns the DOM and the signals, this
 * file owns the policy and is tested on its own.
 */

import { LruCache } from './lru';
import type { TimelineClip } from './vod';
import { formatClock as intlClock, formatNumber, t } from '../i18n';

const PROXY_PREFIX = '/frigate';

/** A small frame is enough for a 128 px wide preview; the full frame would triple the ffmpeg cost. */
export const SNAPSHOT_HEIGHT = 160;

/** One thumbnail request per drag pause. Without it a drag fires on every pixel. */
export const THUMBNAIL_DEBOUNCE_MS = 120;

/** Two ffmpeg runs at a time: the NVR stays responsive while a drag is in progress. */
export const MAX_CONCURRENT_SNAPSHOTS = 2;

/** The client keeps the last 300 previews, so dragging back over a seen region is free. */
export const SNAPSHOT_CACHE_SIZE = 300;

/** Prefetch distance on each side of the playhead, in seconds. */
export const PREFETCH_WINDOW_SECONDS = 10;

/** How often the idle prefetch runs. */
export const PREFETCH_INTERVAL_MS = 2_000;

/** How long an idle callback may be postponed before it runs anyway: always under one interval. */
export const IDLE_TIMEOUT_MS = 1_000;

/** Preview frames are requested at whole seconds, which is the precision a scrub preview needs. */
export function snapshotBucket(ts: number): number {
    return Number.isFinite(ts) ? Math.round(ts) : 0;
}

/**
 * `/frigate/api/{camera}/recordings/{ts}/snapshot.jpg?height=160` — the historical frame the
 * Frigate build actually serves (0.18.4 answers `.webp` with a JPEG, so the extension is honest).
 */
export function snapshotUrl(camera: string, ts: number): string {
    const name = camera.trim();

    if (name === '' || !Number.isFinite(ts)) {
        return '';
    }

    return (
        `${PROXY_PREFIX}/api/${encodeURIComponent(name)}/recordings/${snapshotBucket(ts)}` +
        `/snapshot.jpg?height=${SNAPSHOT_HEIGHT}`
    );
}

/** True when a playable clip covers this wall time. Nothing can be fetched outside one. */
export function isRecorded(clips: readonly TimelineClip[], t: number): boolean {
    if (!Number.isFinite(t)) {
        return false;
    }

    return clips.some(
        (clip) => clip.duration > 0 && t >= clip.start_time && t < clip.end_time,
    );
}

/** The manifest length in seconds: what the scrubber's right edge means. */
export function manifestSeconds(clips: readonly TimelineClip[]): number {
    const total = clips.reduce((sum, clip) => sum + Math.max(0, clip.duration), 0);

    return total / 1000;
}

/** The part of an event a preview needs: its wall interval. */
export type ScrubMarker = {
    id: string;
    start_time: number;
    end_time: number | null;
};

function distanceTo(marker: ScrubMarker, t: number): number {
    const end = marker.end_time ?? marker.start_time;

    if (t < marker.start_time) {
        return marker.start_time - t;
    }

    return t > end ? t - end : 0;
}

/**
 * The event closest to a wall time — the fallback thumbnail when the frame itself has expired.
 * A time inside an event has distance zero, so the containing event always wins over a neighbour.
 */
export function nearestMarker(
    markers: readonly ScrubMarker[],
    t: number,
): ScrubMarker | null {
    if (!Number.isFinite(t) || markers.length === 0) {
        return null;
    }

    let best: ScrubMarker | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;

    for (const marker of markers) {
        const distance = distanceTo(marker, t);

        if (distance < bestDistance) {
            best = marker;
            bestDistance = distance;
        }
    }

    return best;
}

/** `−12 s` / `+37 s`, the two sides of a scrub position. */export function formatSigned(seconds: number): string {
    const value = Math.round(seconds);
    const magnitude = formatNumber(Math.abs(value), { maximum: 0 });

    return value < 0
        ? t('time.offsetNegative', { value: magnitude })
        : t('time.offsetPositive', { value: magnitude });
}

/**
 * The delta pair shown next to the clock: `−12 s / +37 s` is "12 s since the boundary behind the
 * playhead, 37 s until the boundary ahead of it".
 *
 * The boundaries are the event starts and ends of the loaded range, so inside an event the pair
 * brackets that event (`−8 s / +14 s` = 8 s after its start, 14 s before its end) and inside a
 * recording hole it brackets the hole (`−12 s / +37 s` = 12 s after the previous event ended,
 * 37 s before the next one starts). One edge to the left of the range, or to the right of it,
 * leaves a single number.
 */
export function boundaryLabel(t: number, markers: readonly ScrubMarker[]): string | null {
    if (!Number.isFinite(t) || markers.length === 0) {
        return null;
    }

    let behind: number | null = null;
    let ahead: number | null = null;

    const note = (edge: number) => {
        if (!Number.isFinite(edge)) {
            return;
        }

        if (edge <= t && (behind === null || edge > behind)) {
            behind = edge;
        }

        if (edge >= t && (ahead === null || edge < ahead)) {
            ahead = edge;
        }
    };

    for (const marker of markers) {
        note(marker.start_time);

        if (marker.end_time !== null) {
            note(marker.end_time);
        }
    }

    const parts: string[] = [];

    if (behind !== null) {
        parts.push(formatSigned(behind - t));
    }

    if (ahead !== null) {
        parts.push(formatSigned(ahead - t));
    }

    if (parts.length === 2 && parts[0] === parts[1]) {
        // The playhead sits exactly on a boundary: one "at the edge" reading, not two zeros.
        return parts[0];
    }

    return parts.length === 0 ? null : parts.join(' / ');
}

/** `HH:MM:SS` in the browser's timezone, from epoch seconds. */
export function formatClock(epoch: number): string {
    return Number.isFinite(epoch) ? intlClock(epoch) : '--:--:--';
}

/** A loaded frame, ready for an `<img src>`. */
export type Snapshot = {
    url: string;
    /** True when the frame itself failed and this is the nearest event's thumbnail instead. */
    fallback: boolean;
    /** Internal: revokes the object URL when the LRU evicts the entry. */
    revoke?: () => void;
};

/** A non-2xx answer, kept as a status so 404/500 can be told apart from a transport failure. */
export class SnapshotError extends Error {
    readonly status: number;

    constructor(status: number) {
        super(`The snapshot request failed with status ${status}.`);
        this.name = 'SnapshotError';
        this.status = status;
    }
}

export type SnapshotLoader = (url: string, signal: AbortSignal) => Promise<Blob>;

/** Where a priority request stands: the pointer is on it, or it is idle prefetch. */
export type SnapshotPriority = 'current' | 'idle';

export function isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError';
}

function abortError(): Error {
    const error = new Error('The snapshot request was superseded.');
    error.name = 'AbortError';

    return error;
}

export const fetchSnapshot: SnapshotLoader = async (url, signal) => {
    const response = await fetch(url, { signal, credentials: 'same-origin' });

    if (!response.ok) {
        throw new SnapshotError(response.status);
    }

    return response.blob();
};

type Demand = {
    key: string;
    url: string;
    resolve: (snapshot: Snapshot) => void;
    reject: (reason: unknown) => void;
};

type Running = {
    controller: AbortController;
    promise: Promise<Snapshot>;
};

export type ThumbnailQueueOptions = {
    capacity?: number;
    concurrency?: number;
    loader?: SnapshotLoader;
};

/**
 * A bounded, priority-aware loader for scrub thumbnails.
 *
 * - at most `concurrency` requests are in flight, everything else waits;
 * - a `current` request aborts every in-flight request and drops the whole queue, because a
 *   position the pointer has already left is not worth a frame of NVR CPU;
 * - the finished images live in an LRU keyed by camera and whole second, so a repeated position
 *   never reaches the network again;
 * - a 404 (or 5xx) resolves with the nearest event's thumbnail instead of an error.
 */
export class ThumbnailQueue {
    readonly capacity: number;
    readonly concurrency: number;

    private readonly loader: SnapshotLoader;
    private readonly cache: LruCache<string, Snapshot>;
    /** Object URLs that are alive; anything the LRU drops is revoked here. */
    private readonly objects = new Map<string, Snapshot>();
    private readonly running = new Map<string, Running>();
    /** The pointer's newest position. There is only ever one, older ones are rejected. */
    private current: Demand | null = null;
    /** Idle prefetches, served in the order they were asked for, only while a slot is free. */
    private idle: Demand[] = [];
    private fallbackUrl: string | undefined;

    constructor(options: ThumbnailQueueOptions = {}) {
        this.capacity = options.capacity ?? SNAPSHOT_CACHE_SIZE;
        this.concurrency = options.concurrency ?? MAX_CONCURRENT_SNAPSHOTS;
        this.loader = options.loader ?? fetchSnapshot;
        this.cache = new LruCache<string, Snapshot>(this.capacity);

        if (this.concurrency < 1) {
            throw new RangeError(`ThumbnailQueue needs at least one slot, got ${this.concurrency}`);
        }
    }

    /** How many images are cached right now. */
    get size(): number {
        return this.cache.size;
    }

    /** The event thumbnail to show when a frame has expired on the NVR. */
    setFallback(url: string | undefined): void {
        this.fallbackUrl = url || undefined;
    }

    /**
     * The frame at `ts` (epoch seconds). The promise rejects with an `AbortError` when a newer
     * position supersedes it — callers are expected to ignore those.
     */
    get(camera: string, ts: number, priority: SnapshotPriority = 'idle'): Promise<Snapshot> {
        const url = snapshotUrl(camera, ts);

        if (url === '') {
            return Promise.reject(new Error('A snapshot needs a camera name and a finite time.'));
        }

        const key = `${camera.trim()}@${snapshotBucket(ts)}`;
        const cached = this.cache.get(key);

        if (cached) {
            return Promise.resolve(cached);
        }

        const running = this.running.get(key);

        if (running) {
            // The same second is already on the wire: a second request would only make ffmpeg run twice.
            return running.promise;
        }

        if (priority === 'current') {
            this.supersede();
        }

        return new Promise<Snapshot>((resolve, reject) => {
            const demand: Demand = { key, url, resolve, reject };

            if (priority === 'current') {
                this.current = demand;
            } else {
                this.idle.push(demand);
            }

            this.pump();
        });
    }

    /**
     * The cached frame closest to `ts`, real frames first. A drag shows it at once while the exact
     * second is still being fetched, so the preview box is never an empty black rectangle.
     */
    nearest(camera: string, ts: number): Snapshot | null {
        const prefix = `${camera.trim()}@`;
        const target = snapshotBucket(ts);
        let best: { key: string; distance: number; fallback: boolean } | null = null;

        for (const key of this.cache.keys()) {
            if (!key.startsWith(prefix)) {
                continue;
            }

            const snapshot = this.cache.peek(key);

            if (!snapshot) {
                continue;
            }

            const distance = Math.abs(Number(key.slice(prefix.length)) - target);
            const better =
                best === null ||
                (best.fallback && !snapshot.fallback) ||
                (best.fallback === snapshot.fallback && distance < best.distance);

            if (better) {
                best = { key, distance, fallback: snapshot.fallback };
            }
        }

        return best ? (this.cache.peek(best.key) ?? null) : null;
    }

    /** Aborts everything and forgets the cache; the component calls this on unmount. */
    dispose(): void {
        for (const running of this.running.values()) {
            running.controller.abort();
        }

        this.running.clear();
        this.dropQueued();

        for (const object of this.objects.values()) {
            object.revoke?.();
        }

        this.objects.clear();
        this.cache.clear();
    }

    private dropQueued(): void {
        const dropped = this.idle;
        const withheld = this.current;

        this.idle = [];
        this.current = null;

        if (withheld) {
            withheld.reject(abortError());
        }

        for (const demand of dropped) {
            demand.reject(abortError());
        }
    }

    /** A new pointer position makes every outstanding request stale, in flight or not. */
    private supersede(): void {
        for (const running of this.running.values()) {
            running.controller.abort();
        }

        this.dropQueued();
    }

    private pump(): void {
        while (this.running.size < this.concurrency) {
            const demand = this.current ?? this.idle.shift() ?? null;

            if (!demand) {
                return;
            }

            if (demand === this.current) {
                this.current = null;
            }

            this.start(demand);
        }
    }

    private start(demand: Demand): void {
        const controller = new AbortController();
        const promise = this.loader(demand.url, controller.signal)
            .then((blob) => this.store(demand.key, blob))
            .catch((error: unknown): Snapshot => {
                if (isAbortError(error)) {
                    throw error;
                }

                return this.recover(demand.key, error);
            })
            .finally(() => {
                this.running.delete(demand.key);
                this.pump();
            });

        this.running.set(demand.key, { controller, promise });
        promise.then(demand.resolve, demand.reject);
    }

    private store(key: string, blob: Blob): Snapshot {
        const url = URL.createObjectURL(blob);

        return this.remember(key, {
            url,
            fallback: false,
            revoke: () => URL.revokeObjectURL(url),
        });
    }

    /**
     * A frame without a recording behind it is not an error the reviewer should see: the nearest
     * event's thumbnail is the honest answer. The entry is cached too, so dragging back over the
     * same hole does not ask the NVR again for a frame it does not have.
     */
    private recover(key: string, error: unknown): Snapshot {
        const status = error instanceof SnapshotError ? error.status : 0;

        if (this.fallbackUrl && (status === 404 || status >= 500)) {
            return this.remember(key, { url: this.fallbackUrl, fallback: true });
        }

        throw error;
    }

    private remember(key: string, snapshot: Snapshot): Snapshot {
        const previous = this.cache.get(key);

        this.cache.set(key, snapshot);

        if (snapshot.revoke) {
            this.objects.set(key, snapshot);
        }

        if (previous?.revoke && previous !== snapshot) {
            previous.revoke();
            this.objects.delete(key);
        }

        const live = new Set(this.cache.keys());

        for (const [trackedKey, tracked] of this.objects) {
            if (!live.has(trackedKey)) {
                tracked.revoke?.();
                this.objects.delete(trackedKey);
            }
        }

        return snapshot;
    }
}

/**
 * Run `work` when the browser is idle, or after `timeout` at the latest. Returns a canceller.
 *
 * Prefetch runs here so a scrub preview never competes with a drag or a render for the main thread;
 * Safari has no `requestIdleCallback`, so the timeout fallback is the whole implementation there.
 */
export function whenIdle(work: () => void, timeout: number = IDLE_TIMEOUT_MS): () => void {
    const idle = window as Window & {
        requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
        cancelIdleCallback?: (handle: number) => void;
    };

    if (typeof idle.requestIdleCallback === 'function') {
        const handle = idle.requestIdleCallback(work, { timeout });

        return () => idle.cancelIdleCallback?.(handle);
    }

    const timer = setTimeout(work, timeout);

    return () => clearTimeout(timer);
}
