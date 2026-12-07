/**
 * Merged review ranges — the TypeScript mirror of `src/player/ranges.rs`.
 *
 * The browser has to answer one question without a round trip: is the next event inside the
 * manifest that is already loaded? The server answers it once for the event that was opened; this
 * module answers it for every event after that. Both implementations must agree exactly, so
 * `resources/js/lib/ranges.test.ts` and the Rust test suite read the same fixture
 * (`tests/fixtures/ranges-cases.json`).
 *
 * The rules, in the same order the Rust code applies them:
 * 1. an open event (`end_time === null`) ends at `options.now`;
 * 2. its wall interval is split by the recorded spans, and each piece is padded by `options.pad`
 *    but clamped to that span, so the pad never reaches into a recording hole;
 * 3. pieces are sorted and merged when the gap is `<= options.maxGap` and the union stays within
 *    `options.maxLength` (a manifest is capped at `NGINX_VOD_MAX_CLIPS`, so a long cluster becomes
 *    two ranges instead of one request that fails).
 */

export type MergedRange = {
    start: number;
    end: number;
};

/** One event as the merge sees it: `end_time` is `null` while it is still in progress. */
export type RangeEvent = {
    start_time: number;
    end_time: number | null;
};

/** The part of a recorded span the merge needs. */
export type RangeSpan = {
    start_time: number;
    end_time: number;
};

export type MergeOptions = {
    pad: number;
    maxGap: number;
    maxLength: number;
    /** The wall clock for open events, in epoch seconds. */
    now: number;
};

/** Four seconds on each side: enough to see the approach and the exit of a short event. */
export const PAD_SECONDS = 4;

/** Gaps of twenty seconds or less are not worth a second manifest. */
export const MAX_GAP_SECONDS = 20;

/** The same two-hour ceiling as one timeline window. */
export const MAX_RANGE_SECONDS = 7_200;

/** Sorted, disjoint, coverage-clamped ranges for the events. Empty when nothing is recorded. */
export function mergeRanges(
    events: readonly RangeEvent[],
    spans: readonly RangeSpan[],
    options: MergeOptions,
): MergedRange[] {
    const pad = Math.max(0, options.pad);
    const maxGap = Math.max(0, options.maxGap);
    const maxLength = Math.max(0, options.maxLength);
    const pieces: MergedRange[] = [];

    for (const event of events) {
        const start = event.start_time;
        const end = event.end_time ?? options.now;

        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
            continue;
        }

        for (const span of spans) {
            const from = Math.max(start, span.start_time);
            const to = Math.min(end, span.end_time);

            if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
                continue;
            }

            pieces.push({
                start: Math.max(from - pad, span.start_time),
                end: Math.min(to + pad, span.end_time),
            });
        }
    }

    // Total order: the input order never reaches the output.
    pieces.sort((left, right) => left.start - right.start || left.end - right.end);

    const merged: MergedRange[] = [];

    for (const piece of pieces) {
        const last = merged[merged.length - 1];

        if (
            last &&
            piece.start <= last.end + maxGap &&
            Math.max(piece.end, last.end) - last.start <= maxLength
        ) {
            last.end = Math.max(last.end, piece.end);
            continue;
        }

        merged.push({ ...piece });
    }

    return merged;
}

/** The index of the range that contains `t`, if any. A time in a hole matches nothing. */
export function locateRange(ranges: readonly MergedRange[], t: number): number | null {
    if (!Number.isFinite(t)) {
        return null;
    }

    const index = ranges.findIndex((range) => t >= range.start && t <= range.end);

    return index === -1 ? null : index;
}
