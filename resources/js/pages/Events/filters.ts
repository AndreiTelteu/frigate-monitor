/**
 * The form state behind the filter bar, and its conversion to the URL-shaped filter object.
 *
 * The page keeps the draft in local signals so typing stays instant; the debounced visit turns the
 * draft into `EventFilters`, and the same object is what the server re-parses from the URL. Clearing
 * an input therefore removes the parameter from the URL instead of sending an empty value.
 */

import { clearFilters, type EventFilters, type Sort } from '../../lib/events';

export type FilterDraft = {
    cameras: string[];
    labels: string;
    subLabels: string;
    zones: string;
    after: string;
    before: string;
    minScore: string;
    maxScore: string;
    hasClip: '' | 'true' | 'false';
    inProgress: '' | 'true' | 'false';
    q: string;
    sort: Sort;
};

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

/** `datetime-local` in the browser's zone, with seconds: the server compares epoch seconds, and
 * dropping them would move a shared range by up to 59 s on the next filter edit. */
export function epochToLocalInput(epoch: number | null): string {
    if (epoch === null) {
        return '';
    }

    const date = new Date(epoch * 1000);

    if (Number.isNaN(date.getTime())) {
        return '';
    }

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function localInputToEpoch(value: string): number | null {
    if (!value) {
        return null;
    }

    const millis = new Date(value).getTime();

    return Number.isFinite(millis) ? Math.floor(millis / 1000) : null;
}

export function draftFromFilters(filters: EventFilters): FilterDraft {
    return {
        cameras: [...filters.cameras],
        labels: filters.labels[0] ?? '',
        subLabels: filters.subLabels.join(', '),
        zones: filters.zones.join(', '),
        after: epochToLocalInput(filters.after),
        before: epochToLocalInput(filters.before),
        minScore: filters.minScore === null ? '' : String(filters.minScore),
        maxScore: filters.maxScore === null ? '' : String(filters.maxScore),
        hasClip: filters.hasClip === null ? '' : filters.hasClip ? 'true' : 'false',
        inProgress: filters.inProgress === null ? '' : filters.inProgress ? 'true' : 'false',
        q: filters.q ?? '',
        sort: filters.sort,
    };
}

function splitList(value: string): string[] {
    return value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

function numberOrNull(value: string): number | null {
    const trimmed = value.trim();

    if (!trimmed) {
        return null;
    }

    const parsed = Number(trimmed);

    return Number.isFinite(parsed) ? parsed : null;
}

function scoreOrNull(value: string): number | null {
    const parsed = numberOrNull(value);

    return parsed === null ? null : Math.min(1, Math.max(0, parsed));
}

function flagOrNull(value: '' | 'true' | 'false'): boolean | null {
    return value === '' ? null : value === 'true';
}

/** `base` supplies the page size and the fields the bar does not edit, so the URL keeps its shape. */
export function filtersFromDraft(draft: FilterDraft, base: EventFilters = clearFilters()): EventFilters {
    const q = draft.q.trim();

    return {
        ...base,
        cameras: [...draft.cameras],
        labels: draft.labels ? [draft.labels] : [],
        subLabels: splitList(draft.subLabels),
        zones: splitList(draft.zones),
        after: localInputToEpoch(draft.after),
        before: localInputToEpoch(draft.before),
        minScore: scoreOrNull(draft.minScore),
        maxScore: scoreOrNull(draft.maxScore),
        hasClip: flagOrNull(draft.hasClip),
        inProgress: flagOrNull(draft.inProgress),
        q: q ? q : null,
        sort: draft.sort,
        offset: 0,
    };
}

/** The draft with nothing selected, keeping the current page size. */
export function emptyDraft(sort: Sort = 'date_desc'): FilterDraft {
    return {
        cameras: [],
        labels: '',
        subLabels: '',
        zones: '',
        after: '',
        before: '',
        minScore: '',
        maxScore: '',
        hasClip: '',
        inProgress: '',
        q: '',
        sort,
    };
}

export function toggleCamera(draft: FilterDraft, camera: string): FilterDraft {
    const selected = draft.cameras.includes(camera);

    return {
        ...draft,
        cameras: selected
            ? draft.cameras.filter((name) => name !== camera)
            : [...draft.cameras, camera],
    };
}

/** True when the draft differs from the empty one; drives the reset button and the empty state copy. */
export function isDraftEmpty(draft: FilterDraft): boolean {
    return (
        draft.cameras.length === 0 &&
        !draft.labels &&
        !draft.subLabels.trim() &&
        !draft.zones.trim() &&
        !draft.after &&
        !draft.before &&
        !draft.minScore.trim() &&
        !draft.maxScore.trim() &&
        draft.hasClip === '' &&
        draft.inProgress === '' &&
        !draft.q.trim() &&
        draft.sort === 'date_desc'
    );
}
