/**
 * The events grid wired to `/api/stream`.
 *
 * A fake `EventSource` drives the real page: every assertion is about what a reviewer sees after a
 * frame the sync worker would push — a card updated where it stands, a new one slotted into the
 * feed's order, a hidden one left out, the LIVE badge and the cache-busted thumbnail following the
 * event's `end_time`.
 */

import { fireEvent, render, screen, within } from '@solidjs/testing-library';
import { createComponent } from 'solid-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { clearFilters, type EventCardData, type EventFilters } from '../../lib/events';
import {
    THUMBNAIL_REFRESH_MS,
    type EventSourceFactory,
    type EventSourceLike,
    type StreamedEvent,
} from '../../lib/events-store';
import { liveThumbnailUrl, thumbnailUrl } from '../../lib/thumbnails';

import Index, { mergeFeedEvents, type EventsPageProps } from './Index';

const inertia = vi.hoisted(() => ({
    get: vi.fn(),
    reload: vi.fn(),
    visit: vi.fn(),
}));

// The page renders inside `AppLayout`, which reads the Inertia page context. The test provides the
// two pieces it needs and leaves `Link` alone, so cards link exactly as they do in the app.
vi.mock('inertia-adapter-solid', async (importOriginal) => {
    const actual = await importOriginal<typeof import('inertia-adapter-solid')>();

    return {
        ...actual,
        router: inertia,
        usePage: () => ({ url: '/events', component: 'Events/Index', props: {}, version: null }),
    } as unknown as typeof actual;
});

class FakeSource implements EventSourceLike {
    readyState = 0;
    closed = false;

    private readonly listeners = new Map<string, Array<(event: MessageEvent<string>) => void>>();

    constructor(readonly url: string) {}

    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
        const listeners = this.listeners.get(type) ?? [];

        listeners.push(listener);
        this.listeners.set(type, listeners);
    }

    close(): void {
        this.closed = true;
        this.readyState = 2;
    }

    open(): void {
        this.readyState = 1;
        this.emit('open', '');
    }

    emit(type: string, data: string): void {
        for (const listener of this.listeners.get(type) ?? []) {
            listener({ data } as MessageEvent<string>);
        }
    }
}

function sources(): { created: FakeSource[]; factory: EventSourceFactory } {
    const created: FakeSource[] = [];
    const factory: EventSourceFactory = (url) => {
        const source = new FakeSource(url);

        created.push(source);

        return source;
    };

    return { created, factory };
}

function streamed(overrides: Partial<StreamedEvent> = {}): StreamedEvent {
    return {
        id: 'e1',
        camera: 'curte',
        label: 'person',
        sub_label: null,
        zones: [],
        start_time: 1_000,
        end_time: null,
        top_score: 0.5,
        false_positive: false,
        has_clip: true,
        has_snapshot: true,
        plus_id: null,
        box: null,
        data: {},
        ...overrides,
    };
}

/** A card as the server already returned it: the sample events have ended, so none is live yet. */
function card(overrides: Partial<EventCardData> = {}): EventCardData {
    return {
        ...streamed({ end_time: 1_010 }),
        thumbnailUrl: '/frigate/api/events/e1/thumbnail.webp',
        ...overrides,
    };
}

function pageProps(overrides: Partial<EventsPageProps> = {}): EventsPageProps {
    return {
        filters: clearFilters(),
        cameras: [{ name: 'curte', friendlyName: null }],
        labels: ['car', 'person', 'dog'],
        firstPage: {
            items: [
                card({ id: 'e3', label: 'car', start_time: 3_000, end_time: 3_010 }),
                card({ id: 'e2', label: 'person', start_time: 2_000, end_time: 2_010 }),
                card({ id: 'e1', label: 'dog', start_time: 1_000, end_time: 1_010 }),
            ],
            nextOffset: null,
            total: 3,
        },
        counts: { total: 3, labels: [] },
        serverStatus: { ok: true, lastSyncAt: 1_000, servers: [] },
        filterError: null,
        savedViews: [],
        csrfToken: 'token',
        ...overrides,
    };
}

function mount(overrides: Partial<EventsPageProps> = {}, factory?: EventSourceFactory) {
    const props = pageProps({
        streamSource: factory ?? sources().factory,
        ...overrides,
    });
    const result = render(() => createComponent(Index, props));

    return result;
}

function grid(): HTMLElement {
    return screen.getByRole('region', { name: 'Event results' });
}

function cardLinks(): HTMLAnchorElement[] {
    return Array.from(grid().querySelectorAll('a[href^="/events/"]')) as HTMLAnchorElement[];
}

function cardFor(id: string): HTMLAnchorElement {
    const link = cardLinks().find((entry) => entry.getAttribute('href') === `/events/${id}`);

    if (!link) {
        throw new Error(`card ${id} is not rendered`);
    }

    return link;
}

beforeAll(() => {
    // The virtualizer asks the window to scroll; jsdom logs "not implemented" for that.
    window.scrollTo = (() => {}) as typeof window.scrollTo;

    // jsdom has no ResizeObserver; the grid only uses it to measure its column width.
    if (typeof globalThis.ResizeObserver === 'undefined') {
        globalThis.ResizeObserver = class {
            observe(): void {}
            unobserve(): void {}
            disconnect(): void {}
        } as unknown as typeof ResizeObserver;
    }
});

afterEach(() => {
    vi.useRealTimers();
    inertia.reload.mockReset();
    inertia.get.mockReset();
    inertia.visit.mockReset();
});

describe('Events/Index with the stream', () => {
    it('applies stream frames to the loaded rows without refetching', () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });

        const { created, factory } = sources();

        mount({}, factory);
        created[0].open();

        expect(cardLinks().map((link) => link.getAttribute('href'))).toEqual([
            '/events/e3',
            '/events/e2',
            '/events/e1',
        ]);
        expect(screen.queryByText('LIVE')).toBeNull();

        // An upsert for a row already on screen replaces it in place: same slot, new state.
        created[0].emit(
            'event.upsert',
            JSON.stringify(streamed({ id: 'e2', label: 'person', start_time: 2_000, end_time: null })),
        );

        expect(cardLinks().map((link) => link.getAttribute('href'))).toEqual([
            '/events/e3',
            '/events/e2',
            '/events/e1',
        ]);
        expect(within(cardFor('e2')).getByText('LIVE')).toBeTruthy();
        expect(within(cardFor('e2')).getByText(/in progress/)).toBeTruthy();

        const live = cardFor('e2').querySelector('img') as HTMLImageElement;

        expect(live.getAttribute('src')).toBe(liveThumbnailUrl('e2', 0));

        // The store bumps the cache-buster, and only the live card's URL changes with it.
        vi.advanceTimersByTime(THUMBNAIL_REFRESH_MS);

        expect((cardFor('e2').querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(
            liveThumbnailUrl('e2', 1),
        );
        expect((cardFor('e3').querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(
            thumbnailUrl('e3'),
        );

        // A brand-new matching event goes where the feed's order puts it, not on top blindly.
        created[0].emit(
            'event.upsert',
            JSON.stringify(streamed({ id: 'e4', label: 'dog', start_time: 2_500, end_time: null })),
        );

        expect(cardLinks().map((link) => link.getAttribute('href'))).toEqual([
            '/events/e3',
            '/events/e4',
            '/events/e2',
            '/events/e1',
        ]);

        // With no filter narrowing the feed, another new event lands by start time as well.
        created[0].emit(
            'event.upsert',
            JSON.stringify(streamed({ id: 'e5', camera: 'gradina', start_time: 2_800, end_time: null })),
        );

        expect(cardLinks().map((link) => link.getAttribute('href'))).toEqual([
            '/events/e3',
            '/events/e5',
            '/events/e4',
            '/events/e2',
            '/events/e1',
        ]);

        // `event.end` updates the same row and clears the badge; the card does not move.
        created[0].emit(
            'event.end',
            JSON.stringify(streamed({ id: 'e2', label: 'person', start_time: 2_000, end_time: 2_600 })),
        );

        expect(cardLinks().map((link) => link.getAttribute('href'))).toEqual([
            '/events/e3',
            '/events/e5',
            '/events/e4',
            '/events/e2',
            '/events/e1',
        ]);
        expect(within(cardFor('e2')).queryByText('LIVE')).toBeNull();
        expect((cardFor('e2').querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(
            thumbnailUrl('e2'),
        );
        expect(within(cardFor('e4')).getByText('LIVE')).toBeTruthy();

        // A healthy stream never asks the page to reload.
        expect(inertia.reload).not.toHaveBeenCalled();
    });

    it('ignores an update to an event the current camera filter hides', () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });

        const filters: EventFilters = { ...clearFilters(), cameras: ['curte'] };
        const { created, factory } = sources();

        mount({ filters }, factory);
        created[0].open();

        created[0].emit(
            'event.upsert',
            JSON.stringify(streamed({ id: 'e9', camera: 'gradina', start_time: 9_000, end_time: null })),
        );

        expect(cardLinks().map((link) => link.getAttribute('href'))).toEqual([
            '/events/e3',
            '/events/e2',
            '/events/e1',
        ]);
    });

    it('inserts a new event by score when the feed is not sorted by date', () => {
        const filters: EventFilters = { ...clearFilters(), sort: 'score_desc' };
        const items = [
            card({ id: 'a', start_time: 1_000, top_score: 0.9 }),
            card({ id: 'b', start_time: 2_000, top_score: 0.5 }),
            card({ id: 'c', start_time: 3_000, top_score: null }),
        ];
        const patches = new Map([
            ['d', streamed({ id: 'd', start_time: 4_000, top_score: 0.7 })],
            ['e', streamed({ id: 'e', start_time: 5_000, top_score: null })],
        ]);

        const merged = mergeFeedEvents(items, patches, filters);

        // Highest score first, scoreless rows last, and equal scores fall back to the descending
        // id exactly like the server's ORDER BY.
        expect(merged.map((item) => item.id)).toEqual(['a', 'd', 'b', 'e', 'c']);
    });

    it('keeps one connection for every events page mounted in the tab', () => {
        const { created, factory } = sources();
        const first = mount({}, factory);
        const second = mount({}, factory);

        // `useEventsStream` refcounts the tab-wide stream: the second page joins it.
        expect(created).toHaveLength(1);

        first.unmount();
        expect(created[0].closed).toBe(false);

        const third = mount({}, factory);
        expect(created).toHaveLength(1);

        second.unmount();
        expect(created[0].closed).toBe(false);

        third.unmount();
        expect(created[0].closed).toBe(true);

        // Once the tab has no events page left, a new mount opens a fresh connection.
        mount({}, factory);
        expect(created).toHaveLength(2);
    });
});

describe('Events/Index keyboard and ARIA', () => {
    it('exposes one described results region with a single tab stop', () => {
        mount();

        const region = grid();
        const hintId = region.getAttribute('aria-describedby');

        expect(region.getAttribute('aria-label')).toBe('Event results');
        expect(hintId).toBeTruthy();
        expect(document.getElementById(hintId!)?.textContent).toContain(
            'Arrow keys move between cards',
        );

        // Roving tabindex: the whole grid is one Tab stop, not one per card.
        expect(cardLinks().map((link) => link.getAttribute('tabindex'))).toEqual([
            '0',
            '-1',
            '-1',
        ]);
    });

    it('gives every card a link role and a name made of its caption', () => {
        mount();

        // The thumbnail is decorative inside the link, so the camera and the label come from the
        // caption exactly once — no doubled "Car … curte" from an alt text.
        expect(screen.getByRole('link', { name: /^Car .*curte · / })).toBeTruthy();
        expect(screen.getByRole('link', { name: /^Dog .*curte · / })).toBeTruthy();
    });

    it('moves the tab stop with the arrow keys, Home and End', () => {
        mount();

        fireEvent.keyDown(cardFor('e3'), { key: 'ArrowRight' });
        expect(cardLinks().map((link) => link.getAttribute('tabindex'))).toEqual([
            '-1',
            '0',
            '-1',
        ]);

        fireEvent.keyDown(cardFor('e2'), { key: 'End' });
        expect(cardLinks().map((link) => link.getAttribute('tabindex'))).toEqual([
            '-1',
            '-1',
            '0',
        ]);

        fireEvent.keyDown(cardFor('e1'), { key: 'Home' });
        expect(cardLinks().map((link) => link.getAttribute('tabindex'))).toEqual([
            '0',
            '-1',
            '-1',
        ]);

        // Enter needs no handler: the card is a real anchor to the event page.
        expect(cardFor('e3').getAttribute('href')).toBe('/events/e3');
    });

    it('announces how many events are loaded, politely', () => {
        mount();

        const status = screen.getByRole('status');

        expect(status.textContent).toBe('3 events loaded');
        expect(status.getAttribute('aria-live')).toBe('polite');
    });
});

describe('Events/Index saved views', () => {
    it('applies a chosen view as a URL visit that keeps the page state', () => {
        mount({
            savedViews: [
                {
                    id: 7,
                    name: 'Night people',
                    filters: { cameras: ['curte'], labels: ['person'] },
                    query: 'cameras=curte&labels=person',
                    createdAt: 1_700_000_000,
                },
            ],
        });

        const select = screen.getByLabelText('Saved view') as HTMLSelectElement;

        fireEvent.change(select, { target: { value: '7' } });

        expect(inertia.get).toHaveBeenCalledTimes(1);
        expect(inertia.get).toHaveBeenCalledWith(
            '/events?cameras=curte&labels=person',
            {},
            { only: ['filters', 'firstPage', 'counts', 'filterError'], preserveState: true, replace: true },
        );
    });
});
