/**
 * Review playback modes (PBI 019) and their persisted preferences.
 *
 * A mode only answers one question: what happens when the playhead leaves the current event?
 * `Single` stops, `Review` jumps to the next recorded event, `Continuous` keeps playing the merged
 * range, and `Loop` replays the event. The DOM wiring lives in `Events/Show`; this module decides
 * and is tested without a player.
 *
 * The review threshold is `event.end_time + 2 s` (IMPLEMENTATION_PLAN §7.7), never the manifest
 * duration: the manifest often starts before and ends after the event.
 */

import { locateRange, type MergedRange } from '../../lib/ranges';
import type { MessageKey } from '../../i18n';

export const PLAYBACK_MODES = ['single', 'review', 'continuous', 'loop'] as const;

export type PlaybackMode = (typeof PLAYBACK_MODES)[number];

/**
 * `Continuous` plays the recording to its last frame and on into the next range. `Review` stops
 * 2 s after the event ends, which on a padded clip left the last 5–7% of the bar unplayed and read
 * as a player that quits early.
 */
export const DEFAULT_MODE: PlaybackMode = 'continuous';

/** Two seconds after the event ends is enough to see its exit, and far below a 10 s segment. */
export const REVIEW_END_GRACE_SECONDS = 2;

/** localStorage key of the mode; PBI 025 moves player preferences into Settings. */
export const PLAYBACK_MODE_STORAGE_KEY = 'frigate-monitor.player.mode';

/** localStorage key of the speed choice; kept here so a reload starts where the reviewer left. */
export const PLAYBACK_RATE_STORAGE_KEY = 'frigate-monitor.player.rate';

/** The speeds the UI offers. `video.playbackRate` accepts them on VOD (IMPLEMENTATION_PLAN §7.6). */
export const PLAYBACK_RATES = [0.5, 1, 1.5, 2, 4] as const;

export const MIN_PLAYBACK_RATE = 0.5;
export const MAX_PLAYBACK_RATE = 4;

/** Catalog keys, so the mode picker reads in the current language. */
export const MODE_INFO: Record<PlaybackMode, { label: MessageKey; description: MessageKey }> = {
    single: {
        label: 'show.mode.single.label',
        description: 'show.mode.single.description',
    },
    review: {
        label: 'show.mode.review.label',
        description: 'show.mode.review.description',
    },
    continuous: {
        label: 'show.mode.continuous.label',
        description: 'show.mode.continuous.description',
    },
    loop: {
        label: 'show.mode.loop.label',
        description: 'show.mode.loop.description',
    },
};

/** The part of an event a mode needs: its wall-clock boundaries. */
export type ModeEvent = {
    start_time: number;
    end_time: number | null;
};

export type ModeAction =
    | { kind: 'none' }
    /** `Single`: the event ended, pause on its last frame. */
    | { kind: 'pause' }
    /** `Loop`: seek back to the event start, in wall-clock seconds. */
    | { kind: 'replay'; at: number }
    /** `Review`: move to the next recorded event. */
    | { kind: 'next-event' };

export type ModeSample = {
    mode: PlaybackMode;
    /** Wall clock of the playhead now, in epoch seconds. */
    current: number;
    /** Wall clock of the previous sample; `null` right after a seek, a mode or event change. */
    previous: number | null;
    event: ModeEvent;
};

/**
 * What to do after a playback sample.
 *
 * `Review` acts on the absolute position so a coarse `timeupdate` (about 4 Hz) cannot step over
 * the threshold, while `Single` and `Loop` act on the crossing so a reviewer who seeks past the
 * end is not immediately stopped or thrown back.
 */
export function modeActionAt(sample: ModeSample): ModeAction {
    const { mode, current, previous, event } = sample;

    if (mode === 'continuous' || !Number.isFinite(current)) {
        return { kind: 'none' };
    }

    if (mode === 'review') {
        if (event.end_time === null || !Number.isFinite(event.end_time)) {
            return { kind: 'none' };
        }

        return current >= event.end_time + REVIEW_END_GRACE_SECONDS
            ? { kind: 'next-event' }
            : { kind: 'none' };
    }

    if (previous === null || !Number.isFinite(previous)) {
        return { kind: 'none' };
    }

    if (event.end_time === null || !Number.isFinite(event.end_time)) {
        return { kind: 'none' };
    }

    const crossed = previous < event.end_time && current >= event.end_time;

    if (!crossed) {
        return { kind: 'none' };
    }

    return mode === 'single' ? { kind: 'pause' } : { kind: 'replay', at: event.start_time };
}

/**
 * What a mode does when the media element reports `ended`, where no further sample arrives.
 * `event` is required for `Loop`, which replays from its start.
 */
export function mediaEndAction(mode: PlaybackMode, event?: ModeEvent): ModeAction {
    switch (mode) {
        case 'single':
            return { kind: 'pause' };
        case 'review':
            return { kind: 'next-event' };
        case 'loop':
            return event && Number.isFinite(event.start_time)
                ? { kind: 'replay', at: event.start_time }
                : { kind: 'pause' };
        default:
            return { kind: 'none' };
    }
}

/**
 * The event the playhead is in, or the last one it has passed: inside a recording hole this is the
 * event behind the hole, which is exactly the one whose end a mode must act on. Before the first
 * event it returns `null`, so the caller keeps the page's selected event.
 */
export function eventAtTime<T extends RecordedEvent>(
    markers: readonly T[],
    wall: number,
): T | null {
    if (!Number.isFinite(wall)) {
        return null;
    }

    let candidate: T | null = null;

    for (const marker of markers) {
        if (marker.start_time <= wall) {
            candidate = marker;
            continue;
        }

        break;
    }

    return candidate;
}

export type RecordedEvent = {
    id: string;
    start_time: number;
    end_time?: number | null;
};

/**
 * The next event that can actually play, skipping events without a recorded range.
 *
 * This is the review mode's gap skip: an event in a recording hole has no manifest to request, so
 * the page must not stop on it and the browser must never ask for the missing segment.
 */
export function nextRecordedEvent<T extends RecordedEvent>(
    markers: readonly T[],
    ranges: readonly MergedRange[],
    currentId: string,
): { event: T; rangeIndex: number } | null {
    const index = markers.findIndex((marker) => marker.id === currentId);

    if (index === -1) {
        return null;
    }

    for (let next = index + 1; next < markers.length; next += 1) {
        const rangeIndex = locateRange(ranges, markers[next].start_time);

        if (rangeIndex !== null) {
            return { event: markers[next], rangeIndex };
        }
    }

    return null;
}

export function parsePlaybackMode(value: unknown): PlaybackMode {
    return PLAYBACK_MODES.includes(value as PlaybackMode) ? (value as PlaybackMode) : DEFAULT_MODE;
}

export function readStoredMode(
    storage: Pick<Storage, 'getItem'> | null | undefined,
): PlaybackMode {
    try {
        return parsePlaybackMode(storage?.getItem(PLAYBACK_MODE_STORAGE_KEY) ?? null);
    } catch {
        // A blocked storage (private mode, embedded webviews) is a missing preference, not an error.
        return DEFAULT_MODE;
    }
}

export function storeMode(
    storage: Pick<Storage, 'setItem'> | null | undefined,
    mode: PlaybackMode,
): void {
    try {
        storage?.setItem(PLAYBACK_MODE_STORAGE_KEY, mode);
    } catch {
        // Losing the preference is acceptable; the review still works for this visit.
    }
}

/** Clamp a speed into the range `video.playbackRate` supports for VOD; invalid values become 1×. */
export function clampPlaybackRate(value: unknown): number {
    const numeric = typeof value === 'number' ? value : Number(value);

    if (!Number.isFinite(numeric) || numeric <= 0) {
        return 1;
    }

    return Math.min(MAX_PLAYBACK_RATE, Math.max(MIN_PLAYBACK_RATE, numeric));
}

export function readStoredRate(storage: Pick<Storage, 'getItem'> | null | undefined): number {
    try {
        const raw = storage?.getItem(PLAYBACK_RATE_STORAGE_KEY);

        return raw === null || raw === undefined ? 1 : clampPlaybackRate(Number(raw));
    } catch {
        return 1;
    }
}

export function storeRate(
    storage: Pick<Storage, 'setItem'> | null | undefined,
    rate: number,
): void {
    try {
        storage?.setItem(PLAYBACK_RATE_STORAGE_KEY, String(clampPlaybackRate(rate)));
    } catch {
        // Same as storeMode: the current session keeps the chosen speed.
    }
}
