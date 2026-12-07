/**
 * The event feed contract shared by `Events/Index` and `GET /api/events`.
 *
 * Filters travel in the URL and the server parses that exact query string with the same parser the
 * JSON endpoint uses (`src/http/handlers/event_feed.rs`). This module is the one place that turns
 * the filter object back into that query string, so a page URL, an API request and a shared link
 * cannot drift apart.
 */

export const DEFAULT_LIMIT = 50;

export type Sort = 'date_asc' | 'date_desc' | 'score_asc' | 'score_desc';

/** The server's `filters` prop, in the page's camelCase shape. */
export type EventFilters = {
    cameras: string[];
    labels: string[];
    subLabels: string[];
    zones: string[];
    after: number | null;
    before: number | null;
    minScore: number | null;
    maxScore: number | null;
    minLength: number | null;
    maxLength: number | null;
    hasClip: boolean | null;
    inProgress: boolean | null;
    q: string | null;
    recognizedLicensePlates: string[];
    sort: Sort;
    limit: number;
    offset: number;
};

/** One row of `GET /api/events` (snake_case, as the JSON endpoint sends it) plus the server-built
 * thumbnail proxy path. */
export type EventCardData = {
    id: string;
    camera: string;
    label: string;
    sub_label: string | null;
    zones: string[];
    start_time: number;
    end_time: number | null;
    top_score: number | null;
    false_positive: boolean;
    has_clip: boolean;
    has_snapshot: boolean;
    plus_id: string | null;
    box: unknown;
    data: Record<string, unknown>;
    /** Built by the server as `thumbnail.jpg` for the Inertia page; the grid ignores it and derives
     * `thumbnail.webp` from `id` via `lib/thumbnails.ts`, so every card follows one proxy
     * convention. A row merged in from `/api/stream` has no server-built URL at all. */
    thumbnailUrl?: string;
};

export type EventPage = {
    items: EventCardData[];
    nextOffset: number | null;
    total: number;
};

export type CameraOption = {
    name: string;
    friendlyName: string | null;
};

export type LabelCount = {
    label: string;
    count: number;
};

export type ServerStatus = {
    /** `null` means no sync cycle has reported in this process, not "healthy". */
    ok: boolean | null;
    lastSyncAt: number | null;
    servers: Array<{
        server: string;
        ok: boolean;
        lastAttemptAt: number | null;
        lastSuccessAt: number | null;
        consecutiveFailures: number;
        nextAttemptAt: number | null;
        lastError: string | null;
        lastRows: number;
        lastDurationMs: number;
        degradedCameras: string[];
    }>;
};

export type EventPageProps = {
    filters: EventFilters;
    cameras: CameraOption[];
    labels: string[];
    firstPage?: EventPage;
    counts: { total: number; labels: LabelCount[] };
    serverStatus: ServerStatus;
    filterError?: string | null;
};

function appendList(params: URLSearchParams, name: string, values: string[]): void {
    for (const value of values) {
        const trimmed = value.trim();

        if (trimmed) {
            params.append(name, trimmed);
        }
    }
}

function appendNumber(params: URLSearchParams, name: string, value: number | null): void {
    if (value !== null && Number.isFinite(value)) {
        params.set(name, String(value));
    }
}

function appendFlag(params: URLSearchParams, name: string, value: boolean | null): void {
    if (value !== null) {
        params.set(name, value ? '1' : '0');
    }
}

/**
 * The query string for the filters, without `offset` (the page always starts at the first row) and
 * without defaults the server would fill in anyway. Repeated keys (`cameras=a&cameras=b`) are the
 * form the API's parser accepts.
 */
export function filtersToQuery(filters: EventFilters): string {
    const params = new URLSearchParams();

    appendList(params, 'cameras', filters.cameras);
    appendList(params, 'labels', filters.labels);
    appendList(params, 'sub_labels', filters.subLabels);
    appendList(params, 'zones', filters.zones);
    appendList(params, 'recognized_license_plate', filters.recognizedLicensePlates);
    appendNumber(params, 'after', filters.after);
    appendNumber(params, 'before', filters.before);
    appendNumber(params, 'min_score', filters.minScore);
    appendNumber(params, 'max_score', filters.maxScore);
    appendNumber(params, 'min_length', filters.minLength);
    appendNumber(params, 'max_length', filters.maxLength);
    appendFlag(params, 'has_clip', filters.hasClip);
    appendFlag(params, 'in_progress', filters.inProgress);

    const q = filters.q?.trim();

    if (q) {
        params.set('q', q);
    }

    if (filters.sort !== 'date_desc') {
        params.set('sort', filters.sort);
    }

    if (filters.limit !== DEFAULT_LIMIT) {
        params.set('limit', String(filters.limit));
    }

    return params.toString();
}

/** The Inertia page URL for the filters; the URL is the state. */
export function eventPageUrl(filters: EventFilters): string {
    const query = filtersToQuery(filters);

    return query ? `/events?${query}` : '/events';
}

/** The JSON request for one page of the same feed. `limit` and `offset` are always explicit so the
 * grid pages exactly what the first Inertia render showed. */
export function eventApiUrl(filters: EventFilters, offset: number): string {
    const params = new URLSearchParams(filtersToQuery(filters));
    params.set('limit', String(filters.limit));
    params.set('offset', String(Math.max(0, offset)));

    return `/api/events?${params.toString()}`;
}

/** Filters with every field cleared, keeping the page size. */
export function clearFilters(limit: number = DEFAULT_LIMIT): EventFilters {
    return {
        cameras: [],
        labels: [],
        subLabels: [],
        zones: [],
        after: null,
        before: null,
        minScore: null,
        maxScore: null,
        minLength: null,
        maxLength: null,
        hasClip: null,
        inProgress: null,
        q: null,
        recognizedLicensePlates: [],
        sort: 'date_desc',
        limit,
        offset: 0,
    };
}

/** True when anything narrows the feed; page size and sort are presentation, not filters. */
export function hasActiveFilters(filters: EventFilters): boolean {
    return (
        filters.cameras.length > 0 ||
        filters.labels.length > 0 ||
        filters.subLabels.length > 0 ||
        filters.zones.length > 0 ||
        filters.recognizedLicensePlates.length > 0 ||
        filters.after !== null ||
        filters.before !== null ||
        filters.minScore !== null ||
        filters.maxScore !== null ||
        filters.minLength !== null ||
        filters.maxLength !== null ||
        filters.hasClip !== null ||
        filters.inProgress !== null ||
        (filters.q?.trim() ?? '') !== ''
    );
}

/**
 * A stable identity for the filters: list fields are sorted, so `?cameras=a&cameras=b` and the
 * reverse share one cache key and one resource source.
 */
export function filtersKey(filters: EventFilters): string {
    const normalized: EventFilters = {
        ...filters,
        cameras: [...filters.cameras].sort(),
        labels: [...filters.labels].sort(),
        subLabels: [...filters.subLabels].sort(),
        zones: [...filters.zones].sort(),
        recognizedLicensePlates: [...filters.recognizedLicensePlates].sort(),
    };

    return JSON.stringify(normalized);
}

function errorMessage(body: unknown, status: number): string {
    if (body && typeof body === 'object' && 'error' in body) {
        const error = (body as { error?: { message?: unknown } }).error;

        if (error && typeof error.message === 'string') {
            return error.message;
        }
    }

    return `The events request failed with status ${status}.`;
}

/** Fetch one JSON page of the feed. The caller owns the AbortController so a filter change cancels
 * the request that is already in flight. */
export async function fetchEventPage(
    filters: EventFilters,
    offset: number,
    signal?: AbortSignal,
): Promise<EventPage> {
    const response = await fetch(eventApiUrl(filters, offset), {
        signal,
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
    });

    const body: unknown = await response.json().catch(() => null);

    if (!response.ok) {
        throw new Error(errorMessage(body, response.status));
    }

    if (!body || typeof body !== 'object' || !Array.isArray((body as EventPage).items)) {
        throw new Error('The events request returned an unexpected body.');
    }

    const page = body as EventPage;

    return {
        items: page.items,
        nextOffset: page.nextOffset ?? null,
        total: page.total ?? 0,
    };
}
