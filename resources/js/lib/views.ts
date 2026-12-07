/**
 * The saved-view contract between `Events/Index` and `/api/saved-views`.
 *
 * A view stores the URL's filter object, and the server sends back the query string that object
 * stands for. The dropdown navigates to `savedViewUrl(view)`, so applying a view is just another
 * URL visit: the page's back/forward and share behaviour is the filter bar's, not a second state
 * machine. This module keeps the list operations and the two JSON writes in one place.
 */

/** The URL's filter object: the query parameter names and the text values they carry. */
export type UrlFilters = Record<string, string | string[]>;

/** One row as the server sends it. `filters` keeps the JSON types the server stored. */
export type SavedView = {
    id: number;
    name: string;
    filters: Record<string, unknown>;
    /** The query string built from `filters`; empty for "all events". */
    query: string;
    createdAt: number;
};

/** Where the dropdown sends the browser when a view is applied. */
export function savedViewUrl(view: SavedView): string {
    return view.query ? `/events?${view.query}` : '/events';
}

/**
 * The canonical query string as the object the server stores: repeated parameters become arrays,
 * everything else stays a text value. The caller builds the query with `filtersToQuery`, so the
 * view is saved from the filter bar's own serializer rather than a second mapping that could
 * drift from the URL.
 */
export function urlFilters(query: string): UrlFilters {
    const filters: UrlFilters = {};

    for (const [name, value] of new URLSearchParams(query)) {
        const current = filters[name];

        if (current === undefined) {
            filters[name] = value;
        } else if (Array.isArray(current)) {
            current.push(value);
        } else {
            filters[name] = [current, value];
        }
    }

    return filters;
}

/** The caller's view with this name, optionally ignoring the row being renamed. */
export function findView(
    views: readonly SavedView[],
    name: string,
    ignoreId?: number,
): SavedView | undefined {
    const wanted = name.trim();

    return views.find((view) => view.id !== ignoreId && view.name === wanted);
}

/** Insert or replace a view, keeping the list in the server's name order. */
export function upsertView(views: readonly SavedView[], view: SavedView): SavedView[] {
    const next = views.some((entry) => entry.id === view.id)
        ? views.map((entry) => (entry.id === view.id ? view : entry))
        : [...views, view];

    return [...next].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

export function removeView(views: readonly SavedView[], id: number): SavedView[] {
    return views.filter((view) => view.id !== id);
}

/** The app's `{ message, errors }` envelope, or the first field message it carries. */
function errorMessage(body: unknown, status: number): string {
    if (body && typeof body === 'object') {
        const { message, errors } = body as { message?: unknown; errors?: unknown };

        if (errors && typeof errors === 'object') {
            for (const messages of Object.values(errors)) {
                if (Array.isArray(messages) && typeof messages[0] === 'string' && messages[0]) {
                    return messages[0];
                }
            }
        }

        if (typeof message === 'string' && message.trim() !== '') {
            return message;
        }
    }

    return `The saved view request failed with status ${status}.`;
}

async function write<T>(
    method: string,
    url: string,
    csrfToken: string,
    body?: unknown,
): Promise<T | null> {
    const response = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: {
            accept: 'application/json',
            'x-csrf-token': csrfToken,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);

        throw new Error(errorMessage(payload, response.status));
    }

    return response.status === 204 ? null : ((await response.json()) as T);
}

export async function saveView(
    name: string,
    filters: UrlFilters,
    csrfToken: string,
): Promise<SavedView> {
    const saved = await write<{ view: SavedView }>('POST', '/api/saved-views', csrfToken, {
        name,
        filters,
    });

    if (!saved) {
        throw new Error('The saved view response was empty.');
    }

    return saved.view;
}

/** Rename a view, replace its filters, or both. */
export async function updateView(
    id: number,
    changes: { name?: string; filters?: UrlFilters },
    csrfToken: string,
): Promise<SavedView> {
    const saved = await write<{ view: SavedView }>(
        'PUT',
        `/api/saved-views/${id}`,
        csrfToken,
        changes,
    );

    if (!saved) {
        throw new Error('The saved view response was empty.');
    }

    return saved.view;
}

/** Removing a view only deletes its filters; the events it pointed at are untouched. */
export async function deleteView(id: number, csrfToken: string): Promise<void> {
    await write('DELETE', `/api/saved-views/${id}`, csrfToken);
}
