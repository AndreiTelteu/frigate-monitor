import { describe, expect, it } from 'vitest';

import {
    CARD_ASPECT,
    CARD_INFO_HEIGHT,
    GRID_GAP,
    cellWidthFor,
    columnsForWidth,
    rowCountFor,
    rowHeightFor,
    buildRows,
    rowRangeFor,
    rowSizeFor,
    HEADER_HEIGHT,
} from './grid';

describe('columnsForWidth', () => {
    it('grows from three on a phone to six on a desktop', () => {
        expect(columnsForWidth(320)).toBe(3);
        expect(columnsForWidth(559)).toBe(3);
        expect(columnsForWidth(560)).toBe(4);
        expect(columnsForWidth(819)).toBe(4);
        expect(columnsForWidth(820)).toBe(5);
        expect(columnsForWidth(999)).toBe(5);
        expect(columnsForWidth(1000)).toBe(6);
        expect(columnsForWidth(1152)).toBe(6);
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

describe('buildRows', () => {
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime() / 1000;

    it('puts one header before each calendar day and chunks that day into rows', () => {
        const rows = buildRows([at(8, 14), at(8, 13), at(8, 9), at(8, 8), at(7, 22), at(7, 3)], 3);

        expect(rows.map((row) => row.kind)).toEqual(['header', 'cards', 'cards', 'header', 'cards']);
        expect(rows[1]).toEqual({ kind: 'cards', start: 0, end: 3 });
        expect(rows[2]).toEqual({ kind: 'cards', start: 3, end: 4 });
        expect(rows[4]).toEqual({ kind: 'cards', start: 4, end: 6 });
    });

    it('is empty without items and sizes headers separately from cards', () => {
        expect(buildRows([], 3)).toEqual([]);
        expect(rowSizeFor({ kind: 'header', day: 'x', epoch: 0 }, 200)).toBe(HEADER_HEIGHT);
        expect(rowSizeFor({ kind: 'cards', start: 0, end: 3 }, 200)).toBe(200);
    });
});
