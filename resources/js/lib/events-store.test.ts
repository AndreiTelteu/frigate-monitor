/**
 * The event stream client: message parsing, merging rows into a page's list, the reconnect and
 * fallback state machine, and the tab-wide lease.
 *
 * `EventSource` is injected, so these tests describe the protocol the client implements rather
 * than what one browser build does with it: a fake stream drives `open`, `error` and `message`
 * frames exactly as the endpoint's contract says they arrive.
 */

import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EventCardData } from './events';
import {
    MAX_STREAM_FAILURES,
    POLL_INTERVAL_MS,
    SSE_RETRY_MS,
    STREAM_URL,
    THUMBNAIL_REFRESH_MS,
    createEventsStream,
    isLiveEvent,
    liveEventIds,
    mergeStreamEvents,
    parseStreamMessage,
    useEventsStream,
    type EventSourceFactory,
    type EventSourceLike,
    type EventsStream,
    type StreamedEvent,
} from './events-store';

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

function card(overrides: Partial<EventCardData> = {}): EventCardData {
    return {
        ...streamed(),
        thumbnailUrl: '/frigate/api/events/e1/thumbnail.webp',
        ...overrides,
    };
}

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

    /** A permanent failure: the browser has stopped retrying and closed the connection. */
    fail(): void {
        this.readyState = 2;
        this.emit('error', '');
    }

    /** A dropped connection the browser is retrying by itself. */
    drop(): void {
        this.readyState = 0;
        this.emit('error', '');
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

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('parseStreamMessage', () => {
    it('reads one event row as the API shape', () => {
        const row = streamed();

        expect(parseStreamMessage('event.upsert', JSON.stringify(row))).toEqual({
            name: 'event.upsert',
            event: row,
        });
    });

    it('fills in the optional fields a row may omit', () => {
        const parsed = parseStreamMessage(
            'event.end',
            JSON.stringify({ id: 'e9', camera: 'gradina', label: 'car', start_time: 5, end_time: 9 }),
        );

        expect(parsed).toEqual({
            name: 'event.end',
            event: streamed({
                id: 'e9',
                camera: 'gradina',
                label: 'car',
                start_time: 5,
                end_time: 9,
                top_score: null,
                has_clip: false,
                has_snapshot: false,
            }),
        });
    });

    it('reads a sync status with its servers', () => {
        const parsed = parseStreamMessage(
            'sync.status',
            JSON.stringify({
                ok: false,
                lastSyncAt: null,
                servers: [{ server: 'home', ok: false, consecutiveFailures: 2 }],
            }),
        );

        expect(parsed?.name).toBe('sync.status');

        if (parsed?.name !== 'sync.status') {
            throw new Error('expected a sync status');
        }

        expect(parsed.status.ok).toBe(false);
        expect(parsed.status.servers[0].consecutiveFailures).toBe(2);
    });

    it('ignores a frame it cannot trust', () => {
        expect(parseStreamMessage('event.upsert', '{"id":')).toBeNull();
        expect(
            parseStreamMessage('event.upsert', JSON.stringify({ camera: 'curte', label: 'person', start_time: 1 })),
        ).toBeNull();
        expect(parseStreamMessage('event.upsert', JSON.stringify({ ...streamed(), end_time: 'soon' }))).toBeNull();
        expect(parseStreamMessage('message', JSON.stringify(streamed()))).toBeNull();
        expect(parseStreamMessage('sync.status', JSON.stringify('nope'))).toBeNull();
    });
});

describe('mergeStreamEvents', () => {
    it('replaces a known row where it stands and leaves the rest alone', () => {
        const items = [card({ id: 'e2', start_time: 2_000 }), card({ id: 'e1', start_time: 1_000 })];
        const patches = new Map([['e1', streamed({ id: 'e1', end_time: 1_500 })]]);

        const merged = mergeStreamEvents(items, patches);

        expect(merged.map((item) => item.id)).toEqual(['e2', 'e1']);
        expect(merged[0]).toBe(items[0]);
        expect(merged[1].end_time).toBe(1_500);
        expect(merged[1].thumbnailUrl).toBe(items[1].thumbnailUrl);
    });

    it('shows a new event first, newest first', () => {
        const items = [card({ id: 'e1', start_time: 1_000 })];
        const patches = new Map([
            ['e3', streamed({ id: 'e3', start_time: 3_000 })],
            ['e2', streamed({ id: 'e2', start_time: 2_000 })],
        ]);

        expect(mergeStreamEvents(items, patches).map((item) => item.id)).toEqual(['e3', 'e2', 'e1']);
    });

    it('keeps an event the page filters hide out of the list', () => {
        const patches = new Map([['e2', streamed({ id: 'e2', camera: 'gradina' })]]);

        expect(mergeStreamEvents([], patches, (event) => event.camera === 'curte')).toEqual([]);
        expect(mergeStreamEvents([], patches)).toHaveLength(1);
    });

    it('returns the list untouched when nothing changed', () => {
        const items = [card()];

        expect(mergeStreamEvents(items, new Map())).toBe(items);
    });
});

describe('live events', () => {
    it('are the ones without an end time', () => {
        expect(isLiveEvent({ end_time: null })).toBe(true);
        expect(isLiveEvent({ end_time: 10 })).toBe(false);

        const ids = liveEventIds(
            new Map([
                ['e1', streamed({ id: 'e1' })],
                ['e2', streamed({ id: 'e2', end_time: 10 })],
            ]),
        );

        expect([...ids]).toEqual(['e1']);
    });
});

describe('createEventsStream', () => {
    let stream: EventsStream | null = null;

    afterEach(() => {
        stream?.close();
        stream = null;
    });

    it('updates the store from the stream and never refetches', () => {
        const { created, factory } = sources();
        const refresh = vi.fn();

        stream = createEventsStream({ refresh, createSource: factory });

        expect(created[0].url).toBe(STREAM_URL);

        created[0].open();
        expect(stream.transport()).toBe('live');

        created[0].emit('event.upsert', JSON.stringify(streamed()));

        expect(stream.events().get('e1')?.end_time).toBeNull();
        expect(stream.liveIds().has('e1')).toBe(true);

        created[0].emit('event.end', JSON.stringify(streamed({ end_time: 1_010 })));

        expect(stream.events().get('e1')?.end_time).toBe(1_010);
        expect(stream.liveIds().has('e1')).toBe(false);

        expect(refresh).not.toHaveBeenCalled();
    });

    it('keeps the last sync status', () => {
        const { created, factory } = sources();

        stream = createEventsStream({ refresh: () => {}, createSource: factory });
        created[0].emit('sync.status', JSON.stringify({ ok: true, lastSyncAt: 20, servers: [] }));

        expect(stream.sync()).toEqual({ ok: true, lastSyncAt: 20, servers: [] });
    });

    it('skips a broken frame without losing the connection', () => {
        const { created, factory } = sources();

        stream = createEventsStream({ refresh: () => {}, createSource: factory });
        created[0].open();
        created[0].emit('event.upsert', '{not json');
        created[0].emit('event.upsert', JSON.stringify(streamed()));

        expect(stream.transport()).toBe('live');
        expect(stream.events().size).toBe(1);
    });

    it('waits out a reconnect the browser is already making', () => {
        const { created, factory } = sources();

        stream = createEventsStream({ refresh: () => {}, createSource: factory });
        created[0].open();
        created[0].drop();

        expect(stream.transport()).toBe('connecting');
        expect(created).toHaveLength(1);
    });

    it('reconnects once, then falls back to polling', () => {
        const { created, factory } = sources();
        const refresh = vi.fn();

        stream = createEventsStream({ refresh, createSource: factory });
        created[0].open();
        created[0].fail();

        expect(created).toHaveLength(MAX_STREAM_FAILURES);
        expect(stream.transport()).toBe('connecting');

        created[1].fail();

        expect(stream.transport()).toBe('polling');
        expect(refresh).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(POLL_INTERVAL_MS);
        expect(refresh).toHaveBeenCalledTimes(2);
    });

    it('polls immediately when the browser has no EventSource', () => {
        const refresh = vi.fn();

        stream = createEventsStream({ refresh, createSource: null });

        expect(stream.transport()).toBe('polling');
        expect(refresh).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(POLL_INTERVAL_MS * 2);
        expect(refresh).toHaveBeenCalledTimes(3);
        expect(stream.transport()).toBe('polling');
    });

    it('goes back to the stream once it can be opened again', () => {
        const { created, factory } = sources();
        const refresh = vi.fn();

        stream = createEventsStream({ refresh, createSource: factory });
        created[0].fail();
        created[1].fail();

        const pollsBeforeRecovery = 1 + Math.floor(SSE_RETRY_MS / POLL_INTERVAL_MS);

        vi.advanceTimersByTime(SSE_RETRY_MS);

        expect(created).toHaveLength(MAX_STREAM_FAILURES + 1);
        expect(refresh).toHaveBeenCalledTimes(pollsBeforeRecovery);

        created[2].open();
        expect(stream.transport()).toBe('live');

        vi.advanceTimersByTime(POLL_INTERVAL_MS * 3);
        expect(refresh).toHaveBeenCalledTimes(pollsBeforeRecovery);
    });

    it('bumps a cache-busting tick for in-progress thumbnails', () => {
        const { factory } = sources();

        stream = createEventsStream({ refresh: () => {}, createSource: factory });

        expect(stream.thumbnailTick()).toBe(0);

        vi.advanceTimersByTime(THUMBNAIL_REFRESH_MS);
        expect(stream.thumbnailTick()).toBe(1);
    });

    it('stops everything on close', () => {
        const { created, factory } = sources();
        const refresh = vi.fn();

        stream = createEventsStream({ refresh, createSource: factory });
        created[0].open();
        stream.close();

        expect(created[0].closed).toBe(true);

        vi.advanceTimersByTime(THUMBNAIL_REFRESH_MS * 4);
        expect(stream.thumbnailTick()).toBe(0);
        expect(refresh).not.toHaveBeenCalled();
    });
});

describe('useEventsStream', () => {
    function lease(factory: EventSourceFactory) {
        let dispose!: () => void;
        let stream!: EventsStream;

        createRoot((stop) => {
            dispose = stop;
            stream = useEventsStream({ refresh: () => {}, createSource: factory });
        });

        return { stream, dispose };
    }

    it('shares one connection per tab and closes it when the last page leaves', () => {
        const { created, factory } = sources();

        const first = lease(factory);
        const second = lease(factory);

        expect(created).toHaveLength(1);
        expect(first.stream).toBe(second.stream);

        first.dispose();

        expect(created[0].closed).toBe(false);

        second.dispose();

        expect(created[0].closed).toBe(true);

        const third = lease(factory);

        expect(created).toHaveLength(2);

        third.dispose();
        expect(created[1].closed).toBe(true);
    });
});
