/**
 * The event stream client and the local store it feeds.
 *
 * `GET /api/stream` is the app's main channel for new and finished events: the server pushes what
 * the sync worker just committed, so a card appears, updates or loses its LIVE badge without the
 * page refetching anything. One `EventSource` per tab serves every component (`useEventsStream`);
 * the store keeps the latest row per event id and the pages merge it into their own list.
 *
 * When the stream cannot be opened — an older browser without `EventSource`, a proxy that blocks
 * long connections, a session that expired — the client falls back to polling: it calls the page's
 * `refresh` at once and then every 10 s, and keeps retrying the stream once a minute so a fixed
 * endpoint takes over again on its own. Nothing here renders; the page decides what a `polling`
 * transport looks like.
 *
 * The parser is deliberately strict: every message is validated before it reaches the store, so a
 * truncated frame or a stray JSON document cannot replace a card with half a row. A message that
 * fails validation is skipped, not thrown: the next `event.upsert` for that id repairs the card.
 */

import { createSignal, onCleanup, type Accessor } from 'solid-js';

import type { EventCardData, ServerStatus } from './events';

/** The stream the app serves; nginx keeps it unbuffered (`deploy/nginx.conf`). */
export const STREAM_URL = '/api/stream';

/** Fallback cadence while SSE is unavailable (IMPLEMENTATION_PLAN §3.4). */
export const POLL_INTERVAL_MS = 10_000;

/** How long polling waits before trying the stream again. */
export const SSE_RETRY_MS = 60_000;

/** Closed streams before the store decides the endpoint is unusable. */
export const MAX_STREAM_FAILURES = 2;

/** How often an in-progress card asks for a fresh thumbnail. */
export const THUMBNAIL_REFRESH_MS = 15_000;

/** `EventSource` ready states, spelled out because the global is absent outside a browser. */
const CONNECTING = 0;
const CLOSED = 2;

/** One row of `GET /api/events` as `GET /api/stream` sends it: the API model without the
 * Inertia-only thumbnail URL. */
export type StreamedEvent = Omit<EventCardData, 'thumbnailUrl'>;

/** `live` while the `EventSource` is open, `polling` once the fallback took over. */
export type StreamTransport = 'connecting' | 'live' | 'polling';

export type StreamEventName = 'event.upsert' | 'event.end';

export type StreamMessage =
    | { name: StreamEventName; event: StreamedEvent }
    | { name: 'sync.status'; status: ServerStatus };

/** The part of `EventSource` the client uses, so tests can drive a fake one. */
export type EventSourceLike = {
    readyState: number;
    addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
    close(): void;
};

export type EventSourceFactory = (url: string) => EventSourceLike;

export type EventsStreamOptions = {
    url?: string;
    /** Reload the page's current data. Called at once and every `POLL_INTERVAL_MS` while polling. */
    refresh: () => void | Promise<void>;
    /** Injected by tests; the default is the browser's `EventSource`, or polling when absent. */
    createSource?: EventSourceFactory | null;
};

export type EventsStream = {
    transport: Accessor<StreamTransport>;
    /** The latest state of every event the stream has mentioned, keyed by id. */
    events: Accessor<ReadonlyMap<string, StreamedEvent>>;
    /** The last `sync.status`, in the shape of the page's `serverStatus` prop. */
    sync: Accessor<ServerStatus | null>;
    /** The ids still running; their cards carry the LIVE badge. */
    liveIds: Accessor<ReadonlySet<string>>;
    /** Bumped every `THUMBNAIL_REFRESH_MS`: a cache-buster for in-progress thumbnails. */
    thumbnailTick: Accessor<number>;
    /** Merge the stream's rows into a list; see [`mergeStreamEvents`]. */
    merge(items: EventCardData[], accept?: (event: StreamedEvent) => boolean): EventCardData[];
    /** Hand the polling fallback to another page: the tab-wide stream outlives a page. */
    setRefresh(refresh: EventsStreamOptions['refresh']): void;
    close(): void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

/** The row a message carries, normalized so a missing optional field is `null`/`[]` rather than
 * `undefined`: a card merged from the stream must look like a card from `/api/events`. */
function readEvent(value: unknown): StreamedEvent | null {
    if (!isRecord(value)) {
        return null;
    }

    const { id, camera, label, start_time: start } = value;

    if (typeof id !== 'string' || id === '' || typeof camera !== 'string' || typeof label !== 'string') {
        return null;
    }

    if (typeof start !== 'number' || !Number.isFinite(start)) {
        return null;
    }

    const end = value.end_time;

    if (end !== null && (typeof end !== 'number' || !Number.isFinite(end))) {
        return null;
    }

    return {
        id,
        camera,
        label,
        sub_label: textOrNull(value.sub_label),
        zones: Array.isArray(value.zones)
            ? value.zones.filter((zone): zone is string => typeof zone === 'string')
            : [],
        start_time: start,
        end_time: end as number | null,
        top_score: numberOrNull(value.top_score),
        false_positive: value.false_positive === true,
        has_clip: value.has_clip === true,
        has_snapshot: value.has_snapshot === true,
        plus_id: textOrNull(value.plus_id),
        box: value.box ?? null,
        data: isRecord(value.data) ? value.data : {},
    };
}

function readSyncStatus(value: unknown): ServerStatus | null {
    if (!isRecord(value)) {
        return null;
    }

    return {
        ok: typeof value.ok === 'boolean' ? value.ok : null,
        lastSyncAt: numberOrNull(value.lastSyncAt),
        // The server owns this entry shape (`sync::state::ServerSync`); the store only has to
        // reject something that is not a list of objects.
        servers: Array.isArray(value.servers)
            ? (value.servers.filter(isRecord) as ServerStatus['servers'])
            : [],
    };
}

/**
 * One SSE frame, or `null` when it is not a message this client understands. An unknown event
 * name, a keep-alive comment or a body from an older server is ignored rather than shown.
 */
export function parseStreamMessage(name: string, raw: string): StreamMessage | null {
    let value: unknown;

    try {
        value = JSON.parse(raw);
    } catch {
        return null;
    }

    if (name === 'sync.status') {
        const status = readSyncStatus(value);

        return status ? { name, status } : null;
    }

    if (name !== 'event.upsert' && name !== 'event.end') {
        return null;
    }

    const event = readEvent(value);

    return event ? { name, event } : null;
}

/** True while the event has no `end_time`, which is exactly what the LIVE badge shows. */
export function isLiveEvent(event: { end_time: number | null }): boolean {
    return event.end_time === null;
}

/** The ids of the rows still running. */
export function liveEventIds(events: ReadonlyMap<string, StreamedEvent>): Set<string> {
    const ids = new Set<string>();

    for (const event of events.values()) {
        if (isLiveEvent(event)) {
            ids.add(event.id);
        }
    }

    return ids;
}

/**
 * The page's list with the stream's rows applied by id.
 *
 * A known row is replaced in place, so its position in the grid — and the scroll offset — stays
 * put; an unknown id is a new event and goes to the front, newest first, which is where the default
 * date-descending feed would show it. `accept` is the page's filter test: an event the current
 * filters hide must not appear, while an update to a row the page already shows is always applied
 * (the server decided that row belongs when it returned it).
 */
export function mergeStreamEvents(
    items: EventCardData[],
    patches: ReadonlyMap<string, StreamedEvent>,
    accept?: (event: StreamedEvent) => boolean,
): EventCardData[] {
    if (patches.size === 0) {
        return items;
    }

    const merged: EventCardData[] = [];
    const known = new Set<string>();

    for (const item of items) {
        const patch = patches.get(item.id);

        merged.push(patch ? { ...item, ...patch } : item);
        known.add(item.id);
    }

    const added: StreamedEvent[] = [];

    for (const patch of patches.values()) {
        if (known.has(patch.id) || (accept && !accept(patch))) {
            continue;
        }

        added.push(patch);
    }

    if (added.length === 0) {
        return merged;
    }

    added.sort((a, b) => b.start_time - a.start_time);

    return [...added, ...merged];
}

/** The browser's `EventSource`, wrapped so the rest of the module never names the global. */
function browserSource(): EventSourceFactory | null {
    if (typeof EventSource === 'undefined') {
        return null;
    }

    return (url) => {
        const source = new EventSource(url);

        return {
            get readyState() {
                return source.readyState;
            },
            addEventListener: (type, listener) => source.addEventListener(type, listener as EventListener),
            close: () => source.close(),
        };
    };
}

/**
 * Open the stream and keep the store up to date. The caller owns the connection and must call
 * `close()`; pages get this through [`useEventsStream`] instead.
 */
export function createEventsStream(options: EventsStreamOptions): EventsStream {
    const url = options.url ?? STREAM_URL;
    const factory = options.createSource === undefined ? browserSource() : options.createSource;

    const [transport, setTransport] = createSignal<StreamTransport>('connecting');
    // One map mutated in place: a sync cycle can announce hundreds of rows and copying the whole
    // map per message would be quadratic. `equals: false` makes every write notify readers.
    const [events, setEvents] = createSignal<Map<string, StreamedEvent>>(new Map(), { equals: false });
    const [sync, setSync] = createSignal<ServerStatus | null>(null);
    const [thumbnailTick, setThumbnailTick] = createSignal(0);

    let refresh = options.refresh;
    let source: EventSourceLike | null = null;
    let polls: ReturnType<typeof setInterval> | null = null;
    let retries: ReturnType<typeof setInterval> | null = null;
    let thumbnails: ReturnType<typeof setInterval> | null = null;
    let failures = 0;
    let closed = false;

    const remember = (event: StreamedEvent) => {
        setEvents((current) => {
            current.set(event.id, event);

            return current;
        });
    };

    const listener = (name: string) => (message: MessageEvent<string>) => {
        const parsed = parseStreamMessage(name, message.data);

        if (!parsed) {
            return;
        }

        if (parsed.name === 'sync.status') {
            setSync(parsed.status);

            return;
        }

        // `event.upsert` and `event.end` both mean "this is the row now": the end message is the
        // same row with its `end_time` filled in, and that is what clears the LIVE badge.
        remember(parsed.event);
    };

    const runRefresh = () => {
        try {
            void Promise.resolve(refresh()).catch(() => {
                // The page renders its own error; the fallback only has to keep trying.
            });
        } catch {
            // A synchronous throw from the page's refresh is the page's problem, not the store's.
        }
    };

    const stopPolling = () => {
        if (polls !== null) clearInterval(polls);
        if (retries !== null) clearInterval(retries);

        polls = null;
        retries = null;
    };

    const connect = () => {
        if (closed || !factory) {
            return;
        }

        const next = factory(url);
        source = next;

        next.addEventListener('open', () => {
            failures = 0;
            stopPolling();
            setTransport('live');
        });

        for (const name of ['event.upsert', 'event.end', 'sync.status']) {
            next.addEventListener(name, listener(name));
        }

        next.addEventListener('error', () => {
            if (closed || source !== next) {
                return;
            }

            // While the browser is retrying by itself there is nothing to do: `EventSource`
            // reconnects a dropped connection and only closes on a permanent failure (404, a
            // blocked or refused endpoint, an expired session).
            if (next.readyState !== CLOSED) {
                setTransport('connecting');

                return;
            }

            next.close();
            source = null;
            failures += 1;
            setTransport('connecting');

            if (failures < MAX_STREAM_FAILURES) {
                connect();

                return;
            }

            startPolling();
        });
    };

    const tryStream = () => {
        if (!closed && !source) {
            connect();
        }
    };

    const startPolling = () => {
        if (closed || polls !== null) {
            return;
        }

        setTransport('polling');
        runRefresh();
        polls = setInterval(runRefresh, POLL_INTERVAL_MS);

        // Polling is a fallback, not a surrender: a stream that comes back stops the timer.
        if (factory) {
            retries = setInterval(tryStream, SSE_RETRY_MS);
        }
    };

    thumbnails = setInterval(() => setThumbnailTick((tick) => tick + 1), THUMBNAIL_REFRESH_MS);

    if (factory) {
        connect();
    } else {
        startPolling();
    }

    return {
        transport,
        events,
        sync,
        liveIds: () => liveEventIds(events()),
        thumbnailTick,
        merge: (items, accept) => mergeStreamEvents(items, events(), accept),
        setRefresh: (next) => {
            refresh = next;
        },
        close: () => {
            if (closed) {
                return;
            }

            closed = true;
            source?.close();
            source = null;
            stopPolling();

            if (thumbnails !== null) {
                clearInterval(thumbnails);
            }

            thumbnails = null;
        },
    };
}

let shared: { stream: EventsStream; leases: number } | null = null;

/**
 * The tab's one stream, leased for the lifetime of the calling component.
 *
 * An Inertia navigation disposes the page it leaves and mounts the next one; refcounting means the
 * first page opens the connection and the last one closes it, so a tab never accumulates streams
 * and never runs one per card or per component. The page that mounts last owns the polling
 * `refresh`, which is the only page-specific part of the connection.
 */
export function useEventsStream(options: EventsStreamOptions): EventsStream {
    if (!shared) {
        shared = { stream: createEventsStream(options), leases: 0 };
    } else {
        shared.stream.setRefresh(options.refresh);
    }

    const lease = shared;
    lease.leases += 1;

    onCleanup(() => {
        lease.leases -= 1;

        if (lease.leases > 0) {
            return;
        }

        lease.stream.close();

        if (shared === lease) {
            shared = null;
        }
    });

    return lease.stream;
}
