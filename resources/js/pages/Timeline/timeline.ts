/**
 * Pure geometry and navigation helpers for the Timeline page.
 *
 * Every position is derived from epoch seconds and a visible window, never from an array index:
 * the same event therefore sits at the same wall-clock position whether the page shows a whole day
 * or a single hour. The server sends one day of `spans`, `unavailable` gaps and event `markers`;
 * zooming only changes the window, it never re-fetches coverage.
 */

import { labelDisplayName } from '../../lib/labels';

export type Span = {
    start_time: number;
    end_time: number;
    streams: string[];
};

export type Gap = {
    start_time: number;
    end_time: number;
};

/** The event projection the server sends (`event::Marker`). */
export type Marker = {
    id: string;
    start_time: number;
    end_time: number | null;
    label: string;
};

export type DayRange = {
    /** Epoch seconds at the start of the day, in the server's timezone. */
    start: number;
    /** Epoch seconds at the next local midnight (exclusive). */
    end: number;
};

export type Coverage = {
    range: DayRange;
    spans: Span[];
    unavailable: Gap[];
};

/** The visible slice of the day: the whole day, or one hour of it. */
export type Window = {
    start: number;
    end: number;
};

export type Zoom = { level: 'day' } | { level: 'hour'; start: number };

/** A box in percentages of the visible window. */
export type Box = {
    left: number;
    width: number;
};

export const HOUR_SECONDS = 3_600;

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

/** The hour boundaries of a day window. A DST day yields 23 or 25 entries. */
export function hourStarts(range: DayRange): number[] {
    const starts: number[] = [];

    for (let start = range.start; start < range.end - 1e-6; start += HOUR_SECONDS) {
        starts.push(start);
    }

    return starts;
}

/** The hour that contains `epoch`, clamped to the day. */
export function hourAt(range: DayRange, epoch: number): number {
    const starts = hourStarts(range);

    if (starts.length === 0) {
        return range.start;
    }

    const index = clamp(Math.floor((epoch - range.start) / HOUR_SECONDS), 0, starts.length - 1);

    return starts[index];
}

/** The visible window for the current zoom level. */
export function timelineWindow(range: DayRange, zoom: Zoom): Window {
    if (zoom.level === 'day') {
        return range;
    }

    const start = clamp(zoom.start, range.start, Math.max(range.start, range.end - 1));

    return { start, end: Math.min(start + HOUR_SECONDS, range.end) };
}

/** `epoch` as a fraction (0..1) of the window. */
export function windowFraction(epoch: number, window: Window): number {
    const span = window.end - window.start;

    if (span <= 0 || !Number.isFinite(span)) {
        return 0;
    }

    return clamp((epoch - window.start) / span, 0, 1);
}

/**
 * The box for an epoch interval, clipped to the window. An interval that starts before the window
 * keeps a `left` of 0 and its visible width; an interval fully outside it returns `null`.
 */
export function segmentBox(start: number, end: number, window: Window): Box | null {
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
        return null;
    }

    if (end <= window.start || start >= window.end) {
        return null;
    }

    const left = windowFraction(start, window);
    const right = windowFraction(end, window);

    return { left: left * 100, width: (right - left) * 100 };
}

/** A marker's box. A marker without an end is a point (the CSS gives it a minimum width). */
export function markerBox(marker: Marker, window: Window): Box | null {
    return segmentBox(marker.start_time, marker.end_time ?? marker.start_time, window);
}

/** The gaps that are visible in the window, already clipped. */
export function visibleGaps(gaps: readonly Gap[], window: Window): Gap[] {
    return gaps.filter((gap) => segmentBox(gap.start_time, gap.end_time, window) !== null);
}

/** The recording spans that are visible in the window. */
export function visibleSpans(spans: readonly Span[], window: Window): Span[] {
    return spans.filter((span) => segmentBox(span.start_time, span.end_time, window) !== null);
}

/** The days list is ISO dates, so ordinal comparison is chronological comparison. */
export function latestDay(days: readonly string[]): string | null {
    if (days.length === 0) {
        return null;
    }

    const sorted = [...days].sort();

    return sorted[sorted.length - 1] ?? null;
}

/** Whether any recording span overlaps the hour that starts at `hour`. */
export function hourHasRecording(spans: readonly Span[], hour: number): boolean {
    return spans.some((span) => span.start_time < hour + HOUR_SECONDS && span.end_time > hour);
}

/**
 * The previous or next available day, `null` at either edge of the recorded range. A current day
 * that is not in the list (a booking to an empty day) still resolves to the nearest recorded day.
 */
export function neighborDay(days: readonly string[], current: string, direction: -1 | 1): string | null {
    const sorted = [...days].sort();
    const index = sorted.indexOf(current);

    if (index === -1) {
        const candidates = direction === -1 ? [...sorted].reverse() : sorted;
        const match = candidates.find((day) => (direction === -1 ? day < current : day > current));

        return match ?? null;
    }

    return sorted[index + direction] ?? null;
}

export function markerDuration(marker: Marker): number | null {
    if (marker.end_time === null) {
        return null;
    }

    return Math.max(0, marker.end_time - marker.start_time);
}

const clock = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
});

const dayFormat = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
});

const hourFormat = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
});

const hourNumberFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric' });

/** The hour number in the browser's locale, for the hour strip. */
export function formatHourNumber(epoch: number): string {
    return hourNumberFormat.format(new Date(epoch * 1000));
}

/** `HH:MM:SS` in the browser's timezone, from epoch seconds. */
export function formatClock(epoch: number): string {
    return clock.format(new Date(epoch * 1000));
}

/** `HH:MM` in the browser's timezone, for the ruler. */
export function formatHour(epoch: number): string {
    return hourFormat.format(new Date(epoch * 1000));
}

/** The day label in the browser's timezone, from the window start. */
export function formatDay(epoch: number): string {
    return dayFormat.format(new Date(epoch * 1000));
}

export function formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;

    if (hours > 0) {
        return `${hours} h ${minutes} min`;
    }

    if (minutes > 0) {
        return `${minutes} min ${rest} s`;
    }

    return `${rest} s`;
}

/** Tooltip copy: time, label, duration. */
export function markerTooltip(marker: Marker): string {
    const duration = markerDuration(marker);

    return [
        formatClock(marker.start_time),
        labelDisplayName(marker.label),
        duration === null ? 'in progress' : formatDuration(duration),
    ].join(' · ');
}

/** The timeline page URL for a camera and day. */
export function timelineUrl(camera: string, day: string): string {
    return `/timeline?${new URLSearchParams({ camera, day }).toString()}`;
}

/** The existing player route, with an optional seek hint in epoch seconds. */
export function eventUrl(id: string, at?: number): string {
    const path = `/events/${encodeURIComponent(id)}`;

    return at === undefined ? path : `${path}?at=${Math.floor(at)}`;
}
