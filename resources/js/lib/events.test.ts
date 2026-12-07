import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    DEFAULT_LIMIT,
    clearFilters,
    eventApiUrl,
    eventPageUrl,
    fetchEventPage,
    filtersKey,
    filtersToQuery,
    hasActiveFilters,
    type EventFilters,
} from './events';

function filters(overrides: Partial<EventFilters> = {}): EventFilters {
    return { ...clearFilters(), ...overrides };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('filtersToQuery', () => {
    it('sends arrays as repeated parameters the server parser accepts', () => {
        const query = filtersToQuery(
            filters({
                cameras: ['curte', 'gradina'],
                labels: ['person'],
                subLabels: ['alice'],
                zones: ['driveway'],
            }),
        );

        expect(query).toBe(
            'cameras=curte&cameras=gradina&labels=person&sub_labels=alice&zones=driveway',
        );
    });

    it('drops a cleared filter from the URL instead of sending an empty value', () => {
        const before = filtersToQuery(filters({ cameras: ['curte'], labels: ['person'], q: 'van' }));

        expect(before).toContain('cameras=curte');

        const after = filtersToQuery(filters({ cameras: [] }));

        expect(after).not.toContain('cameras');
        expect(after).toBe('');
    });

    it('writes booleans and numbers in the API vocabulary', () => {
        const query = filtersToQuery(
            filters({
                hasClip: true,
                inProgress: false,
                minScore: 0.5,
                maxScore: 0.9,
                after: 1_700_000_000,
                before: 1_700_100_000,
            }),
        );

        const params = new URLSearchParams(query);

        expect(params.get('has_clip')).toBe('1');
        expect(params.get('in_progress')).toBe('0');
        expect(params.get('min_score')).toBe('0.5');
        expect(params.get('max_score')).toBe('0.9');
        expect(params.get('after')).toBe('1700000000');
        expect(params.get('before')).toBe('1700100000');
    });

    it('only writes sort and limit when they differ from the defaults', () => {
        expect(filtersToQuery(filters())).toBe('');
        expect(filtersToQuery(filters({ sort: 'score_desc' }))).toBe('sort=score_desc');
        expect(filtersToQuery(filters({ limit: 200 }))).toBe('limit=200');
    });

    it('keeps a search phrase intact', () => {
        expect(new URLSearchParams(filtersToQuery(filters({ q: 'delivery van' }))).get('q')).toBe(
            'delivery van',
        );
    });
});

describe('eventPageUrl', () => {
    it('is the bare route with no filters', () => {
        expect(eventPageUrl(filters())).toBe('/events');
    });

    it('carries the filters for sharing and back/forward', () => {
        expect(eventPageUrl(filters({ cameras: ['curte'], q: 'person' }))).toBe(
            '/events?cameras=curte&q=person',
        );
    });
});

describe('eventApiUrl', () => {
    it('appends an explicit limit and offset to the same filters', () => {
        const url = eventApiUrl(filters({ cameras: ['curte'], limit: 60 }), 60);
        const params = new URL(url, 'http://localhost').searchParams;

        expect(params.get('cameras')).toBe('curte');
        expect(params.get('limit')).toBe('60');
        expect(params.get('offset')).toBe('60');
    });

    it('defaults the page size to the API default', () => {
        const url = eventApiUrl(clearFilters(), 0);

        expect(url).toContain(`limit=${DEFAULT_LIMIT}`);
        expect(url).toContain('offset=0');
    });
});

describe('clearFilters', () => {
    it('resets every filter and keeps the page size', () => {
        const reset = clearFilters(100);

        expect(hasActiveFilters(reset)).toBe(false);
        expect(reset.limit).toBe(100);
        expect(reset.sort).toBe('date_desc');
        expect(reset.cameras).toEqual([]);
        expect(reset.q).toBeNull();
    });
});

describe('filtersKey', () => {
    it('ignores the order of list values, so both URL spellings share a cache entry', () => {
        expect(filtersKey(filters({ cameras: ['a', 'b'] }))).toBe(
            filtersKey(filters({ cameras: ['b', 'a'] })),
        );
    });

    it('changes when a filter changes', () => {
        expect(filtersKey(filters({ q: 'van' }))).not.toBe(filtersKey(filters()));
    });
});

describe('fetchEventPage', () => {
    it('requests the JSON feed with the filters and offset', async () => {
        const fetchMock = vi.fn(async () => ({
            ok: true,
            status: 200,
            json: async () => ({ items: [], nextOffset: 100, total: 224 }),
        }));

        vi.stubGlobal('fetch', fetchMock);

        const page = await fetchEventPage(filters({ cameras: ['curte'], limit: 100 }), 0);

        expect(page).toEqual({ items: [], nextOffset: 100, total: 224 });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];

        expect(new URL(url, 'http://localhost').searchParams.get('cameras')).toBe('curte');
        expect(new URL(url, 'http://localhost').searchParams.get('limit')).toBe('100');
        expect(init.credentials).toBe('same-origin');
    });

    it('surfaces the API error envelope as the failure message', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({
                ok: false,
                status: 422,
                json: async () => ({
                    error: { code: 'invalid_query', message: 'The query parameters are invalid.' },
                }),
            })),
        );

        await expect(fetchEventPage(filters(), 0)).rejects.toThrow(
            'The filters in this address are not valid. Adjust them and try again.',
        );
    });

    it('rejects a body without an items array', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) })),
        );

        await expect(fetchEventPage(filters(), 0)).rejects.toThrow('unexpected response');
    });
});
