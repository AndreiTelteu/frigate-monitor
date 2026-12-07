/**
 * Pure Live-view logic.
 *
 * The grid, the queue, the retry schedule and the codec decision are all DOM-free functions here
 * so they can be tested without a browser (and without Playwright, which this repo does not use).
 * The page only wires signals to these decisions.
 */

import { formatUnit } from '../i18n';

export const LIVE_LAYOUTS = ['1x1', '2x2', '3x3'] as const;

export type LiveLayout = (typeof LIVE_LAYOUTS)[number];

export const DEFAULT_LAYOUT: LiveLayout = '2x2';

/** `localStorage` key of the grid choice; PBI 025 moves the preference into settings. */
export const LIVE_LAYOUT_STORAGE_KEY = 'frigate-monitor.live.layout';

/** One MSE WebSocket per visible tile, four at a time (IMPLEMENTATION_PLAN §9). */
export const MAX_LIVE_STREAMS = 4;

/** Backoff before the automatic reconnect; the last value repeats until the retry budget is out. */
export const RETRY_BASE_MS = 1_000;
export const RETRY_MAX_MS = 30_000;

/** The reconnect delay is spread by this fraction, so tiles never open their sockets in lockstep. */
export const RETRY_JITTER = 0.2;

/** Failed starts before the tile stops retrying by itself and waits for a click. */
export const MAX_LIVE_RETRIES = 5;

export type LiveCamera = {
    name: string;
    friendlyName: string | null;
};

export type LiveCameraStreams = {
    /** go2rtc stream for the full-resolution variant. */
    main: string | null;
    /** go2rtc stream for the low-resolution variant, when Frigate restreams one. */
    sub: string | null;
};

export type LiveStreamVariant = 'main' | 'sub';

export type LiveCodecs = {
    video: string[];
    audio: string[];
    h265: boolean;
};

export type LiveGo2rtcStatus = {
    ok: boolean;
    message: string | null;
};

export type LiveLatencyMode = 'mse' | 'webrtc';

export function parseLayout(value: unknown): LiveLayout {
    return LIVE_LAYOUTS.includes(value as LiveLayout) ? (value as LiveLayout) : DEFAULT_LAYOUT;
}

/** Tailwind column classes per layout; static strings so the compiler can see them. */
export function layoutClasses(layout: LiveLayout): string {
    switch (layout) {
        case '1x1':
            return 'grid-cols-1';
        case '3x3':
            return 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3';
        default:
            return 'grid-cols-1 md:grid-cols-2';
    }
}

export function readStoredLayout(storage: Pick<Storage, 'getItem'> | null | undefined): LiveLayout {
    try {
        return parseLayout(storage?.getItem(LIVE_LAYOUT_STORAGE_KEY) ?? null);
    } catch {
        // A blocked storage (private mode, embedded webviews) is a missing preference, not an error.
        return DEFAULT_LAYOUT;
    }
}

export function storeLayout(storage: Pick<Storage, 'setItem'> | null | undefined, layout: LiveLayout): void {
    try {
        storage?.setItem(LIVE_LAYOUT_STORAGE_KEY, layout);
    } catch {
        // Losing the preference is acceptable; the grid keeps working for this visit.
    }
}

/**
 * One entry of the visibility set the grid keeps: how much of the tile the viewport shows.
 *
 * `IntersectionObserver` reports a ratio per tile, so "the five visible cameras" is not enough to
 * decide which four stream — a tile barely peeking in from the bottom must not evict one that fills
 * the screen.
 */
export type LiveVisibility = {
    camera: string;
    /** `IntersectionObserver.intersectionRatio`, 0–1. */
    ratio: number;
};

/**
 * Splits the visible cameras into streamed tiles and queued ones.
 *
 * The most visible `limit` cameras keep their stream. A bare camera name counts as fully visible,
 * which keeps the queue callable with plain names; ties keep the one that became visible last, so
 * scrolling into a new row frees the row that left the viewport instead of the one under the cursor.
 * Both lists come back in the order the cameras became visible.
 */
export function selectLiveStreams(
    visible: readonly (string | LiveVisibility)[],
    limit: number = MAX_LIVE_STREAMS,
): { active: string[]; queued: string[] } {
    const ranked = new Map<string, { camera: string; ratio: number; order: number }>();

    visible.forEach((entry, order) => {
        const camera = typeof entry === 'string' ? entry : entry.camera;
        const ratio = typeof entry === 'string' ? 1 : Number.isFinite(entry.ratio) ? entry.ratio : 0;
        const known = ranked.get(camera);

        if (known) {
            // A tile can be reported twice in one observer burst; keep the best look at it and the
            // position where it first appeared.
            known.ratio = Math.max(known.ratio, ratio);

            return;
        }

        ranked.set(camera, { camera, ratio, order });
    });

    const byVisibility = [...ranked.values()].sort(
        (a, b) => b.ratio - a.ratio || b.order - a.order,
    );
    const slot = Math.max(0, limit);
    const kept = byVisibility.slice(0, slot).sort((a, b) => a.order - b.order);
    const waiting = byVisibility.slice(slot).sort((a, b) => a.order - b.order);

    return {
        active: kept.map((entry) => entry.camera),
        queued: waiting.map((entry) => entry.camera),
    };
}

/**
 * Exponential backoff with jitter, capped: 1 s, 2 s, 4 s, 8 s, 16 s, then 30 s, each spread by
 * ±20 %. `random` is injected so the schedule can be asserted; 0.5 gives the exact base delay.
 */
export function retryDelay(attempt: number, random: number = Math.random()): number {
    const exponent = Math.max(0, Math.floor(attempt));
    const base = Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_MAX_MS);
    const spread = Math.min(1, Math.max(0, Number.isFinite(random) ? random : 0.5));
    const jittered = base * (1 - RETRY_JITTER + 2 * RETRY_JITTER * spread);

    return Math.round(Math.min(jittered, RETRY_MAX_MS));
}

export function shouldRetry(failures: number): boolean {
    return failures <= MAX_LIVE_RETRIES;
}

/**
 * A connection that lived this long was healthy: its next drop starts the backoff from scratch
 * instead of inheriting the count of an earlier burst of failures.
 */
export const RECONNECT_STABLE_MS = 10_000;

/**
 * What to do when a live socket closes: `null` means give up and let the tile show its error, and
 * otherwise the delay for the next attempt plus the count to carry into the following one.
 *
 * A stream that flaps every second escalates 1 s → 2 s → 4 s → 8 s → 16 s (jittered) and then
 * stops, so a dead camera costs five attempts, not a reconnect loop. A stream that ran for
 * `RECONNECT_STABLE_MS` before dropping starts again at 1 s — recovery stays fast for a blip.
 */
export function reconnectPlan(
    attempts: number,
    connectedMs: number,
    random: number = Math.random(),
): { attempts: number; delay: number } | null {
    const stable = Number.isFinite(connectedMs) && connectedMs >= RECONNECT_STABLE_MS;
    const carried = stable ? 0 : Math.max(0, Math.floor(Number.isFinite(attempts) ? attempts : 0));

    if (!shouldRetry(carried + 1)) {
        return null;
    }

    return { attempts: carried + 1, delay: retryDelay(carried, random) };
}

/** The go2rtc MSE WebSocket, always through the app's `/frigate` proxy. */
export function mseSocketUrl(stream: string): string {
    return `/frigate/live/mse/api/ws?src=${encodeURIComponent(stream)}`;
}

/** The full snapshot, used by the "snapshot" action (opens full size in a new tab). */
export function latestSnapshotUrl(camera: string): string {
    return `/frigate/api/${encodeURIComponent(camera)}/latest.webp`;
}

/**
 * The camera's events page, newest first: the app's "open the last event" action.
 *
 * The Live props carry no event id, so the tile sends the viewer to the feed filtered to this
 * camera and sorted by date descending — the newest event is the first card. The filter keys are
 * the ones `lib/events.ts` builds, so the URL means the same thing to `Events/Index`.
 */
export function cameraEventsUrl(camera: string): string {
    return `/events?cameras=${encodeURIComponent(camera)}`;
}

/**
 * One frame of the 1 fps fallback. Frigate 0.18.4 resizes with `height` (not `h`; `?h=360` is
 * ignored and still returns the full 1920×1080 image), and the cache-buster makes every tick a
 * fresh request instead of a revalidated one.
 */
export function fallbackFrameUrl(camera: string, tick: number, height = 360): string {
    return `${latestSnapshotUrl(camera)}?height=${height}&ts=${tick}`;
}

export function isH265(codec: string): boolean {
    const name = codec.trim().toLowerCase();

    return name === 'h265' || name === 'hevc' || name.startsWith('hvc1') || name.startsWith('hev1');
}

/** The HEVC MIME a browser must decode for go2rtc's H.265 output to play. */
export const HEVC_MIME = 'video/mp4; codecs="hvc1.1.6.L153.B0"';

/**
 * `'h265'` when go2rtc says the stream is H.265 and this browser cannot decode it — the tile then
 * explains why instead of showing a black frame. Unknown codecs (`null`, empty lists) never warn:
 * the stream is attempted and its own failure path takes over.
 */
export function codecWarning(codecs: LiveCodecs | null | undefined, supportsHevc: boolean): 'h265' | null {
    if (!codecs) {
        return null;
    }

    const reported = codecs.h265 || codecs.video.some(isH265);

    return reported && !supportsHevc ? 'h265' : null;
}

/** Time to first frame, the only latency the client can honestly measure on its own. */
export function formatReadyMs(ms: number): string {
    return ms < 1_000
        ? formatUnit(ms, 'millisecond')
        : formatUnit(ms / 1_000, 'second', 1);
}
