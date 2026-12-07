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

/**
 * Columns from the grid's own width, so the count follows the space it really has (the page caps
 * its content width) rather than the window: three on a phone, up to six on a desktop. Cards keep
 * their aspect ratio, so more columns means smaller cards, never a different shape.
 */
export function columnsForWidth(width: number): number {
    if (width < 560) {
        return 3;
    }

    if (width < 820) {
        return 4;
    }

    if (width < 1000) {
        return 5;
    }

    return 6;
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

/** Height of a day header row, in px (the sticky copy uses the same). */
export const HEADER_HEIGHT = 48;

export type GridRow =
    | { kind: 'header'; day: string; epoch: number }
    | { kind: 'cards'; start: number; end: number };

/** The browser-local calendar day of an epoch, as a stable grouping key. */
export function dayKey(epoch: number): string {
    const date = new Date(epoch * 1000);

    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/**
 * The flat row list of the grid: a header whenever the calendar day changes, then the day's cards
 * in rows of `columns`. Order is the feed's order, so a sort that interleaves days simply repeats
 * a header rather than regrouping.
 */
export function buildRows(starts: readonly number[], columns: number): GridRow[] {
    const perRow = Math.max(1, columns);
    const rows: GridRow[] = [];
    let index = 0;

    while (index < starts.length) {
        const day = dayKey(starts[index]);
        let end = index;

        while (end < starts.length && dayKey(starts[end]) === day) {
            end += 1;
        }

        rows.push({ kind: 'header', day, epoch: starts[index] });

        for (let from = index; from < end; from += perRow) {
            rows.push({ kind: 'cards', start: from, end: Math.min(end, from + perRow) });
        }

        index = end;
    }

    return rows;
}

export function rowSizeFor(row: GridRow, cardRowHeight: number): number {
    return row.kind === 'header' ? HEADER_HEIGHT : cardRowHeight;
}
