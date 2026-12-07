/**
 * The browser merge must agree with `src/player/ranges.rs` on the exact same cases.
 *
 * Both suites read `tests/fixtures/ranges-cases.json`; the Rust test
 * (`player::ranges::tests::the_shared_fixture_matches_the_rust_merge`) parses the same file, so a
 * divergence fails on both sides instead of only in the browser.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    locateRange,
    MAX_GAP_SECONDS,
    MAX_RANGE_SECONDS,
    mergeRanges,
    PAD_SECONDS,
    type MergedRange,
    type MergeOptions,
} from './ranges';

type Fixture = {
    name: string;
    events: Array<{ start: number; end: number | null }>;
    spans: Array<{ start: number; end: number }>;
    options: { pad: number; maxGap: number; maxLength: number; now: number };
    expected: MergedRange[];
};

const cases: Fixture[] = JSON.parse(
    readFileSync(join(process.cwd(), 'tests', 'fixtures', 'ranges-cases.json'), 'utf8'),
);

function run(fixture: Fixture): MergedRange[] {
    const options: MergeOptions = fixture.options;

    return mergeRanges(
        fixture.events.map((event) => ({ start_time: event.start, end_time: event.end })),
        fixture.spans.map((span) => ({ start_time: span.start, end_time: span.end })),
        options,
    );
}

describe('mergeRanges', () => {
    it('parses the shared fixture', () => {
        expect(cases.length).toBeGreaterThan(0);
    });

    for (const fixture of cases) {
        it(`matches the Rust merge: ${fixture.name}`, () => {
            expect(run(fixture)).toEqual(fixture.expected);
        });
    }

    it('keeps the production defaults in step with the Rust constants', () => {
        expect(PAD_SECONDS).toBe(4);
        expect(MAX_GAP_SECONDS).toBe(20);
        expect(MAX_RANGE_SECONDS).toBe(7_200);
    });

    it('yields two ranges, never one that spans a missing segment', () => {
        const ranges = mergeRanges(
            [
                { start_time: 100, end_time: 110 },
                { start_time: 200, end_time: 210 },
            ],
            [{ start_time: 0, end_time: 1_000 }],
            { pad: 4, maxGap: 20, maxLength: 7_200, now: 0 },
        );

        expect(ranges).toHaveLength(2);
        expect(ranges[1].start - ranges[0].end).toBeGreaterThan(MAX_GAP_SECONDS);
    });

    it('never returns overlapping ranges', () => {
        const ranges = mergeRanges(
            [
                { start_time: 100, end_time: 300 },
                { start_time: 150, end_time: 200 },
                { start_time: 340, end_time: 360 },
            ],
            [{ start_time: 0, end_time: 1_000 }],
            { pad: 4, maxGap: 20, maxLength: 7_200, now: 0 },
        );

        for (let index = 1; index < ranges.length; index += 1) {
            expect(ranges[index].start).toBeGreaterThan(ranges[index - 1].end);
        }
    });
});

describe('locateRange', () => {
    const ranges = [
        { start: 96, end: 114 },
        { start: 196, end: 214 },
    ];

    it('finds the range that owns a time, boundaries included', () => {
        expect(locateRange(ranges, 96)).toBe(0);
        expect(locateRange(ranges, 110)).toBe(0);
        expect(locateRange(ranges, 114)).toBe(0);
        expect(locateRange(ranges, 196)).toBe(1);
        expect(locateRange(ranges, 214)).toBe(1);
    });

    it('returns null for a hole, an empty list or a non-finite time', () => {
        expect(locateRange(ranges, 150)).toBeNull();
        expect(locateRange(ranges, 215)).toBeNull();
        expect(locateRange([], 100)).toBeNull();
        expect(locateRange(ranges, Number.NaN)).toBeNull();
    });
});
