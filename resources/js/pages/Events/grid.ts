/**
 * The grid's layout maths, kept pure so the row virtualizer and its tests agree.
 *
 * Every row has the same height (a 16:9 thumbnail plus a fixed caption strip), which is what lets
 * the virtualizer estimate positions without measuring: no layout shift while thumbnails load.
 */

/** Gap between cells and between rows, matching the `gap-4` used by the grid. */
export const GRID_GAP = 16;

/** The caption strip below the thumbnail: label, camera, time/score, in fixed-height slots. */
export const CARD_INFO_HEIGHT = 80;

export function columnsForWidth(width: number): number {
    if (width < 560) {
        return 1;
    }

    if (width < 900) {
        return 2;
    }

    return 3;
}

export function cellWidthFor(width: number, columns: number): number {
    const usable = Math.max(0, width - GRID_GAP * (columns - 1));

    return usable / columns;
}

export function rowHeightFor(width: number, columns: number): number {
    return Math.round(cellWidthFor(width, columns) * (9 / 16)) + CARD_INFO_HEIGHT + GRID_GAP;
}

export function rowCountFor(items: number, columns: number): number {
    return Math.ceil(items / Math.max(1, columns));
}

/** The half-open card index range (`start`, `end`) drawn by one virtual row. */
export function rowRangeFor(items: number, rowIndex: number, columns: number): [number, number] {
    const start = Math.min(items, rowIndex * Math.max(1, columns));

    return [start, Math.min(items, start + Math.max(1, columns))];
}
