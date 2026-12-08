/**
 * The review page's contract and its decision functions.
 *
 * `Events/Show` renders one player plus Prev/Next navigation. The server sends the merged ranges
 * around the event and the local markers; everything after that is decided here without another
 * round trip:
 *
 * - the next event inside the range the manifest already covers is a `currentTime` write — no Hls
 *   instance, no manifest request, no Inertia visit;
 * - an event in another range means loading that range's manifest (prefetched while idle).
 *
 * `planNavigation` is the pure function that draws the line, and `seekOffset` is the only place
 * the review cushion lives.
 */

import { eventAtTime, type RecordedEvent } from '../../components/player/modes';
import { manifestTime, type TimelineClip } from '../../lib/vod';
import { formatUnit, t } from '../../i18n';
import { locateRange, type MergedRange } from '../../lib/ranges';
import type { EventCardData } from '../../lib/events';
import { apiErrorMessage } from '../../lib/api-errors';

/** Landing a little past `start_time` skips the keyframe lead-in that precedes the event. */
export const SEEK_CUSHION_SECONDS = 0.35;

export type ReviewMarker = {
    id: string;
    start_time: number;
    end_time: number | null;
    label: string;
};

export type ReviewResponse = {
    hlsUrl: string;
    clipUrl: string;
    posterUrl: string;
    snapshotUrl: string;
    /** The range the manifest covers: the merged range, not the event. */
    range: MergedRange;
    timelines: Record<string, TimelineClip[]>;
    codecsCompatible: boolean;
    stream: string;
    source: string;
    camera: string;
    ranges: MergedRange[];
    currentRangeIndex: number | null;
    markers: ReviewMarker[];
};

/** One loaded manifest, ready for the player. */
export type RangeManifest = {
    hlsUrl: string;
    clips: TimelineClip[];
};

/**
 * The event row the page renders. The server sends the API's snake_case shape, so a card and a
 * detail page cannot disagree about a field.
 */
export type EventDetail = Omit<EventCardData, 'thumbnailUrl'>;

/** Previous and next event of the same camera, as the page links to them. */
export type Neighbors = {
    prev: ReviewMarker | null;
    next: ReviewMarker | null;
};

export type EventNoteItem = { id: number; body: string; createdAt: number };

export type EventTagItem = { id: number; name: string; color: string | null };

/**
 * Everything `GET /events/{id}` sends. The playback body is deliberately not here: deriving it
 * needs the NVR, so the page fetches it from `GET /api/events/{id}/playback` (see `reviewFor`).
 */
export type ShowPageProps = {
    event: EventDetail;
    /** The detected frame (`snapshot.jpg`), as a server-built `/frigate/...` proxy path. */
    snapshotUrl: string;
    /** The progressive MP4 download, as a server-built `/frigate/...` proxy path. */
    clipUrl: string;
    neighbors: Neighbors;
    notes: EventNoteItem[];
    tags: EventTagItem[];
};

export type NavPlan =
    | { kind: 'none' }
    | { kind: 'unrecorded'; event: ReviewMarker }
    | { kind: 'in-range'; event: ReviewMarker; rangeIndex: number }
    | { kind: 'cross-range'; event: ReviewMarker; rangeIndex: number };

/** The event id from an Inertia URL (`/events/<id>?x=1`). */
export function eventIdFromUrl(url: string): string {
    const path = url.split('?')[0].split('#')[0];
    const last = path.split('/').filter(Boolean).pop() ?? '';

    try {
        return decodeURIComponent(last);
    } catch {
        return last;
    }
}

export function eventUrl(id: string): string {
    return `/events/${encodeURIComponent(id)}`;
}

/**
 * The timeline page zoomed to this event. `at` is the wall-clock second the timeline should open
 * on; `event` is what the page highlights once it has the day's coverage.
 */
export function timelineUrl(camera: string, startTime: number, eventId: string): string {
    const params = new URLSearchParams({
        camera,
        at: String(Math.floor(startTime)),
        event: eventId,
    });

    return `/timeline?${params.toString()}`;
}

/**
 * How long the event lasted, at the precision a review actually needs: tenths of a second for the
 * short ones, minutes and seconds for the rest. An open event says so instead of pretending to end.
 */
export function durationLabel(start: number, end: number | null): string {
    if (end === null) {
        return t('time.inProgress');
    }

    const seconds = Math.max(0, Math.round((end - start) * 10) / 10);

    if (seconds < 60) {
        return formatUnit(seconds, 'second', 1);
    }

    const whole = Math.round(seconds);
    const minutes = Math.floor(whole / 60);

    if (minutes < 60) {
        return `${formatUnit(minutes, 'minute')} ${formatUnit(whole % 60, 'second')}`;
    }

    return `${formatUnit(Math.floor(minutes / 60), 'hour')} ${formatUnit(minutes % 60, 'minute')}`;
}

/**
 * The offset inside the manifest for an event, in seconds, plus the review cushion.
 * The same number the server would use for `startPosition`.
 */
export function seekOffset(
    startTime: number,
    clips: readonly TimelineClip[],
    cushion: number = SEEK_CUSHION_SECONDS,
): number {
    return manifestTime(startTime, clips) / 1000 + cushion;
}

/** The recording pad before an event: showing it lets a viewer see what led up to the detection. */
export const EVENT_LEAD_SECONDS = 4;

/**
 * Where to start playing an event: a few seconds before it, not on its first detection frame.
 * Starting exactly at the event start skipped the lead-in, which on a short clip is several percent
 * of the bar and looked like the video had already jumped ahead.
 */
export function eventSeek(startTime: number, clips: readonly TimelineClip[]): number {
    return Math.max(0, seekOffset(startTime, clips, -EVENT_LEAD_SECONDS));
}

/**
 * The event a playback mode must act on at wall time `wall`.
 *
 * Playback starts `EVENT_LEAD_SECONDS` before an event, so during that lead-in the latest event
 * that has already started is the *previous* one. Looking that far ahead makes the lead-in belong
 * to the event it leads into: otherwise review mode would see the previous event's end threshold
 * already passed, jump back to this event's start, and loop without ever playing it.
 */
export function playingEventAt<T extends RecordedEvent>(
    markers: readonly T[],
    wall: number,
): T | null {
    return eventAtTime(markers, wall + EVENT_LEAD_SECONDS);
}

/** The marker with this id, or `null` when the review window does not contain it. */
export function markerById(markers: readonly ReviewMarker[], id: string): ReviewMarker | null {
    return markers.find((marker) => marker.id === id) ?? null;
}

/**
 * What "Prev"/"Next" must do to reach the neighbouring event.
 *
 * `currentRangeIndex` is the range whose manifest is loaded. A target in that same range is an
 * in-range seek; anything else is a manifest switch. A target with no recorded range has nothing
 * to play and is reported instead of silently doing nothing.
 */
export function planNavigation(
    markers: readonly ReviewMarker[],
    ranges: readonly MergedRange[],
    currentRangeIndex: number | null,
    currentId: string,
    direction: -1 | 1,
): NavPlan {
    const index = markers.findIndex((marker) => marker.id === currentId);

    if (index === -1) {
        return { kind: 'none' };
    }

    const target = markers[index + direction];

    if (!target) {
        return { kind: 'none' };
    }

    const rangeIndex = locateRange(ranges, target.start_time);

    if (rangeIndex === null) {
        return { kind: 'unrecorded', event: target };
    }

    return rangeIndex === currentRangeIndex
        ? { kind: 'in-range', event: target, rangeIndex }
        : { kind: 'cross-range', event: target, rangeIndex };
}

function errorMessage(body: unknown, status: number, what: string): string {
    return apiErrorMessage(body, status);
}

async function getJson(url: string, signal: AbortSignal | undefined, what: string): Promise<unknown> {
    const response = await fetch(url, {
        signal,
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
    });
    const body: unknown = await response.json().catch(() => null);

    if (!response.ok) {
        throw new Error(errorMessage(body, response.status, what));
    }

    return body;
}

/** `GET /api/events/:id/playback` with the review window. */
export async function fetchReview(id: string, signal?: AbortSignal): Promise<ReviewResponse> {
    const body = await getJson(
        `/api/events/${encodeURIComponent(id)}/playback`,
        signal,
        'The playback request',
    );

    if (!body || typeof body !== 'object' || typeof (body as ReviewResponse).hlsUrl !== 'string') {
        throw new Error(t('errors.unexpectedBody'));
    }

    return body as ReviewResponse;
}

/** The server answers `private, max-age=10` and caches the derivation for as long. */
const REVIEW_FRESH_MS = 10_000;
const REVIEW_KEPT = 20;

const recentReviews = new Map<string, { at: number; promise: Promise<ReviewResponse> }>();

/**
 * The review of an event, shared between whoever asks within ten seconds.
 *
 * A card warms it on pointer-down, so by the time the click has navigated the request is already
 * in flight (or done) and the page awaits the same promise instead of starting a second one. A
 * failure is forgotten at once: the next ask, such as a retry, goes back to the network.
 */
export function reviewFor(id: string): Promise<ReviewResponse> {
    const now = Date.now();
    const known = recentReviews.get(id);

    if (known && now - known.at < REVIEW_FRESH_MS) {
        return known.promise;
    }

    const promise = fetchReview(id);

    recentReviews.set(id, { at: now, promise });
    promise.catch(() => {
        if (recentReviews.get(id)?.promise === promise) {
            recentReviews.delete(id);
        }
    });

    while (recentReviews.size > REVIEW_KEPT) {
        const oldest = recentReviews.keys().next().value;

        if (oldest === undefined) {
            break;
        }

        recentReviews.delete(oldest);
    }

    return promise;
}

/** Starts the request for an event the reader is about to open; the outcome is picked up later. */
export function warmReview(id: string): void {
    reviewFor(id).catch(() => undefined);
}

/** Forgets what `reviewFor` kept, so the next call asks the server again. */
export function forgetReview(id: string): void {
    recentReviews.delete(id);
}

/**
 * The manifest of one merged range, through the timeline endpoint.
 *
 * Returns `null` when the range has no playable clip: there is nothing to switch to, and the
 * caller keeps the current manifest instead of loading a broken one.
 */
export async function fetchRangeManifest(
    camera: string,
    range: MergedRange,
    signal?: AbortSignal,
): Promise<RangeManifest | null> {
    const params = new URLSearchParams({
        camera,
        from: String(range.start),
        to: String(range.end),
    });
    const body = (await getJson(`/api/timeline?${params.toString()}`, signal, 'The timeline request')) as {
        windows?: Array<{ hlsUrl?: string; timelines?: Record<string, TimelineClip[]> }>;
    } | null;
    const window = body?.windows?.[0];

    if (!window?.hlsUrl) {
        return null;
    }

    const clips = window.timelines?.auto ?? [];

    return clips.length > 0 ? { hlsUrl: window.hlsUrl, clips } : null;
}

/**
 * Update the address bar without an Inertia visit. `replace` keeps Back pointing at the grid
 * instead of walking through every event the reviewer stepped through.
 *
 * Inertia keeps its page in `history.state`; its `url` is rewritten with the new id so a Back and
 * Forward round trip restores the event that is actually playing rather than the one first opened.
 */
export function replaceEventUrl(id: string): void {
    if (typeof window === 'undefined') {
        return;
    }

    const path = eventUrl(id);
    const state = window.history.state as Record<string, unknown> | null;
    const page =
        state && typeof state === 'object'
            ? (state.page as { url?: string } | null | undefined)
            : null;

    if (page && typeof page === 'object') {
        window.history.replaceState({ ...state, page: { ...page, url: path } }, '', path);
        return;
    }

    window.history.replaceState(state, '', path);
}
