import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    deleteView,
    findView,
    removeView,
    saveView,
    savedViewUrl,
    updateView,
    upsertView,
    urlFilters,
    type SavedView,
} from './views';

function view(overrides: Partial<SavedView> = {}): SavedView {
    return {
        id: 1,
        name: 'Night people',
        filters: {},
        query: '',
        createdAt: 1_700_000_000,
        ...overrides,
    };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('urlFilters', () => {
    it('turns repeated parameters into arrays and keeps the rest as text', () => {
        expect(urlFilters('cameras=curte&cameras=gradina&q=gate%20door&has_clip=1')).toEqual({
            cameras: ['curte', 'gradina'],
            q: 'gate door',
            has_clip: '1',
        });
    });

    it('is empty for all events', () => {
        expect(urlFilters('')).toEqual({});
    });
});

describe('savedViewUrl', () => {
    it('navigates to the query the server built from the stored filters', () => {
        expect(savedViewUrl(view({ query: 'cameras=curte&labels=person' }))).toBe(
            '/events?cameras=curte&labels=person',
        );
    });

    it('navigates to the unfiltered page for a view of all events', () => {
        expect(savedViewUrl(view())).toBe('/events');
    });
});

describe('the view list', () => {
    it('finds a duplicate by trimmed name, ignoring the row being renamed', () => {
        const views = [view({ id: 1, name: 'Night people' }), view({ id: 2, name: 'Driveway' })];

        expect(findView(views, '  Night people ')?.id).toBe(1);
        expect(findView(views, 'Night people', 1)).toBeUndefined();
        expect(findView(views, 'Nothing')).toBeUndefined();
    });

    it('inserts a new view in name order and replaces a stored one in place', () => {
        const views = [view({ id: 1, name: 'B' }), view({ id: 2, name: 'D' })];
        const sorted = upsertView(views, view({ id: 3, name: 'C' }));

        expect(sorted.map((entry) => entry.name)).toEqual(['B', 'C', 'D']);

        const replaced = upsertView(sorted, view({ id: 2, name: 'A' }));

        expect(replaced.map((entry) => entry.name)).toEqual(['A', 'B', 'C']);
        expect(replaced).toHaveLength(3);
    });

    it('removes only the requested row', () => {
        const views = [view({ id: 1 }), view({ id: 2 })];

        expect(removeView(views, 1).map((entry) => entry.id)).toEqual([2]);
    });
});

describe('the saved-view writes', () => {
    it('posts the name and current URL filters with the page token', async () => {
        const fetchMock = vi.fn(async () => ({
            ok: true,
            status: 201,
            json: async () => ({ view: view({ id: 7, name: 'Driveway', query: 'cameras=curte' }) }),
        }));

        vi.stubGlobal('fetch', fetchMock);

        const saved = await saveView('Driveway', { cameras: 'curte' }, 'token');

        expect(saved.id).toBe(7);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];

        expect(url).toBe('/api/saved-views');
        expect(init.method).toBe('POST');
        expect(init.headers).toMatchObject({
            accept: 'application/json',
            'content-type': 'application/json',
            'x-csrf-token': 'token',
        });
        expect(JSON.parse(String(init.body))).toEqual({
            name: 'Driveway',
            filters: { cameras: 'curte' },
        });
    });

    it('puts only the fields that change when renaming or replacing', async () => {
        const fetchMock = vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ view: view({ id: 4, name: 'Renamed' }) }),
        }));

        vi.stubGlobal('fetch', fetchMock);

        await updateView(4, { name: 'Renamed' }, 'token');

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];

        expect(url).toBe('/api/saved-views/4');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(String(init.body))).toEqual({ name: 'Renamed' });
    });

    it('deletes a view without a body', async () => {
        const fetchMock = vi.fn(async () => ({ ok: true, status: 204, json: async () => null }));

        vi.stubGlobal('fetch', fetchMock);

        await deleteView(9, 'token');

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];

        expect(url).toBe('/api/saved-views/9');
        expect(init.method).toBe('DELETE');
        expect(init.body).toBeUndefined();
    });

    it('surfaces the first field error from the 422 envelope', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: false,
                status: 422,
                json: async () => ({
                    message: 'The name has already been taken. (and 1 more error)',
                    errors: {
                        name: ['You already have a saved view named "Driveway".'],
                        'filters.min_score': ['The `min_score` parameter must be between 0 and 1.'],
                    },
                }),
            })),
        );

        await expect(saveView('Driveway', {}, 'token')).rejects.toThrow(
            'You already have a saved view named "Driveway".',
        );
    });
});
