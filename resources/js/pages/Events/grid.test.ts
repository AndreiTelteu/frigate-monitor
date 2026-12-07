import { describe, expect, it } from 'vitest';

import {
    CARD_ASPECT,
    CARD_INFO_HEIGHT,
    GRID_GAP,
    cellWidthFor,
    columnsForWidth,
    rowCountFor,
    rowHeightFor,
    rowRangeFor,
} from './grid';

describe('columnsForWidth', () => {
    it('steps from one to three columns at the breakpoints', () => {
        expect(columnsForWidth(320)).toBe(2);
        expect(columnsForWidth(559)).toBe(2);
        expect(columnsForWidth(560)).toBe(2);
        expect(columnsForWidth(899)).toBe(2);
        expect(columnsForWidth(900)).toBe(3);
        expect(columnsForWidth(1200)).toBe(3);
    });
});

describe('rowHeightFor', () => {
    it('is a 16:9 thumbnail plus the fixed caption strip and the row gap', () => {
        const width = 1200;
        const columns = 3;
        const cell = cellWidthFor(width, columns);

        // 1200 minus two gaps, split three ways.
        expect(cell).toBeCloseTo((1200 - 2 * GRID_GAP) / 3, 6);
        expect(rowHeightFor(width, columns)).toBe(
            Math.round(cell * CARD_ASPECT) + CARD_INFO_HEIGHT + GRID_GAP,
        );
    });

    it('grows with the cell, never collapses', () => {
        expect(rowHeightFor(1200, 1)).toBeGreaterThan(rowHeightFor(320, 1));
        expect(rowHeightFor(320, 1)).toBeGreaterThan(CARD_INFO_HEIGHT);
    });
});

describe('rowCountFor', () => {
    it('rounds a partial last row up', () => {
        expect(rowCountFor(0, 3)).toBe(0);
        expect(rowCountFor(3, 3)).toBe(1);
        expect(rowCountFor(4, 3)).toBe(2);
        expect(rowCountFor(224, 3)).toBe(75);
    });

    it('never divides by zero', () => {
        expect(rowCountFor(4, 0)).toBe(4);
    });
});

describe('rowRangeFor', () => {
    it('returns a half-open range clipped to the item count', () => {
        expect(rowRangeFor(5, 0, 3)).toEqual([0, 3]);
        expect(rowRangeFor(5, 1, 3)).toEqual([3, 5]);
        expect(rowRangeFor(5, 2, 3)).toEqual([5, 5]);
    });

    it('hands every item to exactly one row', () => {
        const items = 224;
        const columns = 3;
        const seen: number[] = [];

        for (let row = 0; row < rowCountFor(items, columns); row += 1) {
            const [start, end] = rowRangeFor(items, row, columns);

            for (let index = start; index < end; index += 1) {
                seen.push(index);
            }
        }

        expect(seen).toHaveLength(items);
        expect(seen[0]).toBe(0);
        expect(seen[items - 1]).toBe(items - 1);
    });
});
