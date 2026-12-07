import { describe, expect, it } from 'vitest';

import {
    HOUR_SECONDS,
    hourAt,
    hourHasRecording,
    hourStarts,
    latestDay,
    markerBox,
    neighborDay,
    segmentBox,
    timelineWindow,
    visibleGaps,
    windowFraction,
    type DayRange,
    type Marker,
} from './timeline';

/** An arbitrary local day, so the tests never depend on the machine's timezone. */
const DAY: DayRange = { start: 1_000_000, end: 1_000_000 + 86_400 };

function marker(startOffset: number, endOffset: number): Marker {
    return {
        id: `event-${startOffset}`,
        start_time: DAY.start + startOffset,
        end_time: DAY.start + endOffset,
        label: 'person',
    };
}

function close(actual: number, expected: number): void {
    expect(actual).toBeCloseTo(expected, 9);
}

describe('marker positions', () => {
    it('uses epoch seconds at day zoom', () => {
        const noon = marker(12 * HOUR_SECONDS, 12 * HOUR_SECONDS + 60);
        const box = markerBox(noon, timelineWindow(DAY, { level: 'day' }));

        expect(box).not.toBeNull();
        close(box!.left, 50);
        close(box!.width, (60 / 86_400) * 100);
    });

    it('puts the same wall-clock minute in the right place at hour zoom', () => {
        const halfPastNoon = marker(12 * HOUR_SECONDS + 30 * 60, 12 * HOUR_SECONDS + 30 * 60 + 60);

        const day = markerBox(halfPastNoon, timelineWindow(DAY, { level: 'day' }));
        const hour = markerBox(
            halfPastNoon,
            timelineWindow(DAY, { level: 'hour', start: DAY.start + 12 * HOUR_SECONDS }),
        );

        close(day!.left, (12.5 / 24) * 100);
        close(hour!.left, 50);
        close(hour!.width, (60 / HOUR_SECONDS) * 100);
    });

    it('clips a marker that starts before the visible window', () => {
        const early = marker(-600, 600);
        const box = markerBox(early, timelineWindow(DAY, { level: 'day' }));

        expect(box).not.toBeNull();
        expect(box!.left).toBe(0);
        close(box!.width, (600 / 86_400) * 100);
    });

    it('drops a marker that is fully outside the window', () => {
        expect(markerBox(marker(-600, -1), { start: DAY.start, end: DAY.end })).toBeNull();
        expect(markerBox(marker(86_400, 86_500), { start: DAY.start, end: DAY.end })).toBeNull();
    });
});

describe('window maths', () => {
    it('maps epoch seconds to a fraction and clamps the edges', () => {
        expect(windowFraction(DAY.start, DAY)).toBe(0);
        expect(windowFraction(DAY.end, DAY)).toBe(1);
        expect(windowFraction(DAY.start - 1, DAY)).toBe(0);
        expect(windowFraction(DAY.end + 1, DAY)).toBe(1);
    });

    it('derives the hour window from the clicked epoch', () => {
        const epoch = DAY.start + 13 * HOUR_SECONDS + 59 * 60;
        const window = timelineWindow(DAY, { level: 'hour', start: hourAt(DAY, epoch) });

        expect(window.start).toBe(DAY.start + 13 * HOUR_SECONDS);
        expect(window.end).toBe(DAY.start + 14 * HOUR_SECONDS);
    });

    it('announces every hour of the day and their recording coverage', () => {
        const hours = hourStarts(DAY);

        expect(hours).toHaveLength(24);
        expect(hours[0]).toBe(DAY.start);
        expect(hours[23]).toBe(DAY.start + 23 * HOUR_SECONDS);
        expect(hourHasRecording([{ start_time: DAY.start, end_time: DAY.start + 10, streams: [] }], hours[0])).toBe(true);
        expect(hourHasRecording([{ start_time: DAY.start, end_time: DAY.start + 10, streams: [] }], hours[1])).toBe(false);
    });
});

describe('gap hatching', () => {
    it('keeps unavailable intervals only where they meet the window', () => {
        const gaps = visibleGaps(
            [
                { start_time: DAY.start - 600, end_time: DAY.start + 600 },
                { start_time: DAY.start + 5_000, end_time: DAY.start + 6_000 },
                { start_time: DAY.end + 1, end_time: DAY.end + 100 },
            ],
            DAY,
        );

        expect(gaps).toHaveLength(2);
    });

    it('clips a gap that crosses a day boundary', () => {
        const [leading, trailing] = visibleGaps(
            [
                { start_time: DAY.start - 600, end_time: DAY.start + 600 },
                { start_time: DAY.end - 600, end_time: DAY.end + 600 },
            ],
            DAY,
        );

        const leadingBox = segmentBox(leading.start_time, leading.end_time, DAY)!;
        const trailingBox = segmentBox(trailing.start_time, trailing.end_time, DAY)!;

        expect(leadingBox.left).toBe(0);
        close(leadingBox.width, (600 / 86_400) * 100);
        close(trailingBox.left, ((86_400 - 600) / 86_400) * 100);
        close(trailingBox.left + trailingBox.width, 100);
    });
});

describe('day navigation', () => {
    const days = ['2026-12-01', '2026-12-03', '2026-12-07'];

    it('moves to the previous and next recorded day', () => {
        expect(neighborDay(days, '2026-12-03', -1)).toBe('2026-12-01');
        expect(neighborDay(days, '2026-12-03', 1)).toBe('2026-12-07');
    });

    it('clamps at both edges of the recorded range', () => {
        expect(neighborDay(days, '2026-12-01', -1)).toBeNull();
        expect(neighborDay(days, '2026-12-07', 1)).toBeNull();
    });

    it('resolves an empty day to its nearest recorded neighbour', () => {
        expect(neighborDay(days, '2026-12-04', -1)).toBe('2026-12-03');
        expect(neighborDay(days, '2026-12-04', 1)).toBe('2026-12-07');
    });

    it('knows the newest recorded day for the empty-state shortcut', () => {
        expect(latestDay(days)).toBe('2026-12-07');
        expect(latestDay([])).toBeNull();
    });
});
