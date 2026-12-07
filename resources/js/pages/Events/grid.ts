/**
 * The grid's layout maths, kept pure so the row virtualizer and its tests agree.
 *
 * Every row has the same height (a 16:9 thumbnail plus a fixed caption strip), which is what lets
 * the virtualizer estimate positions without measuring: no layout shift while thumbnails load.
 */

/** Gap between cells and between rows, a hairline of canvas between tiles. */
export const GRID_GAP = 6;

/** The caption now overlays the thumbnail, so the strip below it is zero; kept so row maths stay explicit. */
export const CARD_INFO_HEIGHT = 0;

/**
 * Card height over width. Portrait-leaning (4:5) so a standing person or a car fills the frame;
 * the 16:9 snapshot is cropped to the centre with `object-cover`.
 */
export const CARD_ASPECT = 5 / 4;

export function columnsForWidth(width: number): number {
    // Two per row from the smallest phone up: thumbnails carry the list, not captions.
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
    return Math.round(cellWidthFor(width, columns) * CARD_ASPECT) + CARD_INFO_HEIGHT + GRID_GAP;
}

export function rowCountFor(items: number, columns: number): number {
    return Math.ceil(items / Math.max(1, columns));
}

/** The half-open card index range (`start`, `end`) drawn by one virtual row. */
export function rowRangeFor(items: number, rowIndex: number, columns: number): [number, number] {
    const start = Math.min(items, rowIndex * Math.max(1, columns));

    return [start, Math.min(items, start + Math.max(1, columns))];
}
