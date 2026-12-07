/**
 * Pure Live-view logic.
 *
 * The grid, the queue, the retry schedule and the codec decision are all DOM-free functions here
 * so they can be tested without a browser (and without Playwright, which this repo does not use).
 * The page only wires signals to these decisions.
 */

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
 * Splits the visible cameras into streamed tiles and queued ones.
 *
 * `visible` is ordered by the moment each camera became visible (oldest first). The most recently
 * visible `limit` cameras keep their stream, the oldest are evicted — so scrolling into a new row
 * frees the row that left the viewport instead of the one under the cursor.
 */
export function selectLiveStreams(
    visible: readonly string[],
    limit: number = MAX_LIVE_STREAMS,
): { active: string[]; queued: string[] } {
    const unique = [...new Set(visible)];
    const split = Math.max(0, unique.length - Math.max(0, limit));

    return { active: unique.slice(split), queued: unique.slice(0, split) };
}

/** `attempt` is zero-based: 1 s, 2 s, 4 s, 8 s, 16 s, then 30 s. */
export function retryDelay(attempt: number): number {
    const exponent = Math.max(0, Math.floor(attempt));

    return Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_MAX_MS);
}

export function shouldRetry(failures: number): boolean {
    return failures <= MAX_LIVE_RETRIES;
}

/** The go2rtc MSE WebSocket, always through the app's `/frigate` proxy. */
export function mseSocketUrl(stream: string): string {
    return `/frigate/live/mse/api/ws?src=${encodeURIComponent(stream)}`;
}

/** The full snapshot, used by the "snapshot" link (opens full size in a new tab). */
export function latestSnapshotUrl(camera: string): string {
    return `/frigate/api/${encodeURIComponent(camera)}/latest.webp`;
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
    return ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1_000).toFixed(1)} s`;
}
