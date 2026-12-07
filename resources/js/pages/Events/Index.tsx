import { Link, router } from 'inertia-adapter-solid';
import {
    createEffect,
    createMemo,
    createResource,
    createSignal,
    createUniqueId,
    For,
    onCleanup,
    onMount,
    Show,
} from 'solid-js';

import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import ErrorState from '../../components/ui/ErrorState';
import Skeleton from '../../components/ui/Skeleton';
import AppLayout from '../../layouts/AppLayout';
import {
    eventPageUrl,
    fetchEventPage,
    filtersKey,
    filtersToQuery,
    hasActiveFilters,
    type EventCardData,
    type EventPage,
    type EventPageProps,
    type EventFilters,
    type Sort,
} from '../../lib/events';
import { type SavedView } from '../../lib/views';
import {
    mergeStreamEvents,
    useEventsStream,
    type EventSourceFactory,
    type StreamedEvent,
} from '../../lib/events-store';
import { cx } from '../../lib/classes';
import { LruCache } from '../../lib/lru';
import { readHoverPreview } from '../../lib/settings';
import { hoverPreviewWarning } from '../../lib/thumbnails';
import Icon from '../../components/player/icons';
import { formatDate, formatMoment, t, type MessageKey } from '../../i18n';

import EventGrid from './EventGrid';
import FilterBar from './FilterBar';
import {
    draftFromFilters,
    emptyDraft,
    filtersFromDraft,
    isDraftEmpty,
    epochToLocalInput,
    type FilterDraft,
} from './filters';

const CHIP =
    'inline-flex min-h-11 shrink-0 items-center rounded-pill border px-4 text-sm font-medium whitespace-nowrap ' +
    'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

function chipClass(selected: boolean): string {
    return cx(
        CHIP,
        selected
            ? 'border-accent bg-accent text-accent-fg'
            : 'border-line-strong bg-surface-raised text-fg hover:bg-surface-overlay',
    );
}

/** Pages held in memory across filter changes, scroll-backs and detail-page round trips. */
const pageCache = new LruCache<string, EventPage>(20);

const FILTER_DEBOUNCE_MS = 250;
const LOAD_MORE_DISTANCE_PX = 400;

type LoadedPage = { offset: number; page: EventPage };

function cachedPages(filters: EventFilters, first: EventPage): LoadedPage[] {
    const key = filtersKey(filters);
    const pages: LoadedPage[] = [];
    let offset = first.nextOffset;

    while (offset !== null && pages.length < pageCache.capacity) {
        const page = pageCache.get(`${key}|${offset}`);

        if (!page) {
            break;
        }

        pages.push({ offset, page });
        offset = page.nextOffset;
    }

    return pages;
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError';
}

export type EventsPageProps = EventPageProps & {
    /** The caller's saved filter sets, loaded with the page. */
    savedViews: SavedView[];
    /** The web group's CSRF token, for the view dropdown's JSON writes. */
    csrfToken: string;
    /** Test seam only: a fake `EventSource` instead of the browser's. Inertia never sends it. */
    streamSource?: EventSourceFactory | null;
};

function compareIds(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The server's `ORDER BY` (`src/models/event.rs::ordered`), so a row that arrives over the stream
 * lands where the next page request would have put it. Score orders keep unscored rows last in both
 * directions; every remaining tie is broken by id.
 */
export function compareFeedEvents(
    a: Pick<EventCardData, 'id' | 'start_time' | 'top_score'>,
    b: Pick<EventCardData, 'id' | 'start_time' | 'top_score'>,
    sort: Sort,
): number {
    const ascending = sort === 'date_asc' || sort === 'score_asc';
    const direction = ascending ? 1 : -1;

    if (sort === 'date_asc' || sort === 'date_desc') {
        const byStart = a.start_time - b.start_time;

        return byStart === 0 ? compareIds(a.id, b.id) * direction : byStart * direction;
    }

    if (a.top_score === null || b.top_score === null) {
        if (a.top_score === b.top_score) {
            return compareIds(a.id, b.id) * direction;
        }

        return a.top_score === null ? 1 : -1;
    }

    const byScore = a.top_score - b.top_score;

    return byScore === 0 ? compareIds(a.id, b.id) * direction : byScore * direction;
}

/** Diacritic-free, lower-case text: the same fold the server applies to its `search` column. */
function foldSearchText(value: string): string {
    return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function textField(event: StreamedEvent, key: string): string {
    const value = event.data[key];

    return typeof value === 'string' ? value : '';
}

/**
 * The client-side half of `filters` in `GET /api/events`, for deciding whether an event the stream
 * announced belongs in the loaded list. It mirrors `event.rs::filtered`; the search is a
 * token-containment approximation of PostgreSQL's full-text match, which is enough to keep an
 * obviously unrelated event out of the grid.
 */
export function matchesFeedFilters(event: StreamedEvent, filters: EventFilters): boolean {
    if (filters.cameras.length > 0 && !filters.cameras.includes(event.camera)) {
        return false;
    }

    if (filters.labels.length > 0 && !filters.labels.includes(event.label)) {
        return false;
    }

    if (
        filters.subLabels.length > 0 &&
        (event.sub_label === null || !filters.subLabels.includes(event.sub_label))
    ) {
        return false;
    }

    if (filters.zones.length > 0 && !event.zones.some((zone) => filters.zones.includes(zone))) {
        return false;
    }

    if (filters.after !== null && event.start_time <= filters.after) {
        return false;
    }

    if (filters.before !== null && event.start_time >= filters.before) {
        return false;
    }

    if (
        filters.minScore !== null &&
        (event.top_score === null || event.top_score < filters.minScore)
    ) {
        return false;
    }

    if (
        filters.maxScore !== null &&
        (event.top_score === null || event.top_score > filters.maxScore)
    ) {
        return false;
    }

    // The server subtracts two timestamps; a NULL duration satisfies neither bound.
    if (filters.minLength !== null || filters.maxLength !== null) {
        if (event.end_time === null) {
            return false;
        }

        const length = event.end_time - event.start_time;

        if (filters.minLength !== null && length < filters.minLength) {
            return false;
        }

        if (filters.maxLength !== null && length > filters.maxLength) {
            return false;
        }
    }

    if (filters.hasClip !== null && event.has_clip !== filters.hasClip) {
        return false;
    }

    if (filters.inProgress !== null && (event.end_time === null) !== filters.inProgress) {
        return false;
    }

    const query = filters.q?.trim() ?? '';

    if (query !== '') {
        const tokens = foldSearchText(query).split(/\s+/).filter(Boolean);
        const searchable = foldSearchText(
            [
                event.label,
                event.sub_label ?? '',
                textField(event, 'description'),
                textField(event, 'recognized_license_plate'),
            ].join(' '),
        );

        if (!tokens.every((token) => searchable.includes(token))) {
            return false;
        }
    }

    if (filters.recognizedLicensePlates.length > 0) {
        const plate = textField(event, 'recognized_license_plate');

        const matchesPlate = filters.recognizedLicensePlates.some((pattern) => {
            if (!pattern.startsWith('^') && !/[.[\]?+*]/.test(pattern)) {
                return plate === pattern;
            }

            try {
                return new RegExp(pattern).test(plate);
            } catch {
                return false;
            }
        });

        if (!matchesPlate) {
            return false;
        }
    }

    return true;
}

/**
 * The loaded list with the stream's rows applied.
 *
 * `mergeStreamEvents` owns the in-place part: a known id replaces the row where it stands, which is
 * what keeps an `event.end` from moving the card under the pointer and what keeps the virtualizer's
 * row count unchanged. New matching ids are then inserted by the feed's sort order rather than
 * unconditionally at the front, because the user may be looking at oldest-first or by score.
 */
export function mergeFeedEvents(
    items: EventCardData[],
    patches: ReadonlyMap<string, StreamedEvent>,
    filters: EventFilters,
): EventCardData[] {
    if (patches.size === 0) {
        return items;
    }

    const merged = mergeStreamEvents(items, patches, () => false);
    const known = new Set(items.map((item) => item.id));
    const additions: StreamedEvent[] = [];

    for (const patch of patches.values()) {
        if (!known.has(patch.id) && matchesFeedFilters(patch, filters)) {
            additions.push(patch);
        }
    }

    if (additions.length === 0) {
        return merged;
    }

    additions.sort((a, b) => compareFeedEvents(a, b, filters.sort));

    for (const addition of additions) {
        let low = 0;
        let high = merged.length;

        while (low < high) {
            const middle = (low + high) >> 1;

            if (compareFeedEvents(merged[middle], addition, filters.sort) <= 0) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        merged.splice(low, 0, addition);
    }

    return merged;
}

export default function Index(props: EventsPageProps) {
    // Unique per page instance: the results region points at this id for its keyboard hint.
    const helpId = createUniqueId();

    // The full filter panel is for people who know what they are looking for, so it starts folded
    // at every width; the quick chips above it cover the common cases. jsdom has no matchMedia,
    // so tests keep the panel visible.
    const hasMatchMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';
    const [filtersOpen, setFiltersOpen] = createSignal(!hasMatchMedia());

    // The Settings page owns this preference; reading it on mount is enough because a change there
    // is followed by a navigation back here.
    const [hoverPreview] = createSignal(readHoverPreview(typeof window === 'undefined' ? null : window.localStorage));
    const [draft, setDraft] = createSignal<FilterDraft>(draftFromFilters(props.filters));
    const firstPageKey = filtersKey(props.filters);
    const initialPages = props.firstPage ? cachedPages(props.filters, props.firstPage) : [];

    const [extraPages, setExtraPages] = createSignal<LoadedPage[]>(initialPages);
    const [nextOffset, setNextOffset] = createSignal<number | null>(
        initialPages.length > 0
            ? initialPages[initialPages.length - 1].page.nextOffset
            : (props.firstPage?.nextOffset ?? null),
    );
    const [error, setError] = createSignal<string | null>(null);
    const [request, setRequest] = createSignal<{
        key: string;
        filters: EventFilters;
        offset: number;
    } | null>(null);
    const [requesting, setRequesting] = createSignal(false);

    let inFlight: AbortController | undefined;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let lastKey = firstPageKey;

    // The stream only asks for a reload while it is polling; a healthy SSE connection updates the
    // rows below from its own store. `only` keeps the reload to the feed props; `reload` already
    // preserves component state and the scroll position.
    const refresh = () => {
        router.reload({
            only: ['filters', 'firstPage', 'counts', 'serverStatus', 'filterError'],
        });
    };

    // One connection per tab: the store refcounts this hook, so a remount does not open a second
    // EventSource and the last mounted events page owns the polling fallback.
    const stream = useEventsStream({ refresh, createSource: props.streamSource });

    const [page] = createResource(request, async (next) => {
        const key = `${next.key}|${next.offset}`;
        const cached = pageCache.get(key);

        if (cached) {
            return { offset: next.offset, page: cached };
        }

        inFlight?.abort();

        const controller = new AbortController();
        inFlight = controller;

        try {
            const result = await fetchEventPage(next.filters, next.offset, controller.signal);
            pageCache.set(key, result);

            return { offset: next.offset, page: result };
        } catch (failure) {
            if (isAbort(failure)) {
                return null;
            }

            throw failure;
        } finally {
            setRequesting(false);

            if (inFlight === controller) {
                inFlight = undefined;
            }
        }
    });

    // One list, first page from Inertia and later pages from JSON, deduplicated by id so a sync
    // that shifts offsets between two requests cannot draw a row twice.
    const loadedItems = createMemo(() => {
        const seen = new Set<string>();
        const all: EventCardData[] = [];

        for (const item of [
            ...(props.firstPage?.items ?? []),
            ...extraPages().flatMap((entry) => entry.page.items),
        ]) {
            if (!seen.has(item.id)) {
                seen.add(item.id);
                all.push(item);
            }
        }

        return all;
    });

    // What the stream announced since the last page load, applied to the loaded rows.
    const items = createMemo(() => mergeFeedEvents(loadedItems(), stream.events(), props.filters));

    // New filters arrived (a visit, back/forward, or a shared URL): drop the old continuation and
    // adopt the server's normalized values, which may differ from the raw input.
    createEffect(() => {
        const key = filtersKey(props.filters);

        if (key === lastKey) {
            return;
        }

        lastKey = key;
        inFlight?.abort();
        setRequest(null);
        setRequesting(false);
        setExtraPages([]);
        setNextOffset(props.firstPage?.nextOffset ?? null);
        setError(null);
        setDraft(draftFromFilters(props.filters));
    });

    createEffect(() => {
        const loaded = page();
        const wanted = request()?.offset;

        if (!loaded || wanted === undefined || wanted !== loaded.offset) {
            return;
        }

        setError(null);
        setNextOffset(loaded.page.nextOffset);
        setExtraPages((current) => {
            if (current.some((entry) => entry.offset === loaded.offset)) {
                return current;
            }

            return [...current, loaded];
        });
    });

    createEffect(() => {
        const failure = page.error;

        setRequesting(false);

        if (failure) {
            setError(message(failure));
        }
    });

    const loadNext = () => {
        const offset = nextOffset();

        if (offset === null || requesting()) {
            return;
        }

        const filters = props.filters;

        setRequesting(true);
        setRequest({ key: filtersKey(filters), filters, offset });
    };

    const maybeLoadMore = () => {
        if (nextOffset() === null || requesting()) {
            return;
        }

        const remaining =
            document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);

        if (remaining < LOAD_MORE_DISTANCE_PX) {
            loadNext();
        }
    };

    onMount(() => {
        const onScroll = () => maybeLoadMore();

        window.addEventListener('scroll', onScroll, { passive: true });
        requestAnimationFrame(maybeLoadMore);

        onCleanup(() => {
            window.removeEventListener('scroll', onScroll);
            clearTimeout(debounce);
            inFlight?.abort();
        });
    });

    // A short page (or a wide viewport) may leave the end of the list above the scroll trigger.
    createEffect(() => {
        items().length;
        requesting();
        nextOffset();
        requestAnimationFrame(maybeLoadMore);
    });

    const apply = (next: FilterDraft, immediate = false) => {
        setDraft(next);
        clearTimeout(debounce);

        const visit = () => {
            router.get(
                eventPageUrl(filtersFromDraft(next, props.filters)),
                {},
                {
                    only: ['filters', 'firstPage', 'counts', 'filterError'],
                    preserveState: true,
                    replace: true,
                },
            );
        };

        if (immediate) {
            visit();

            return;
        }

        debounce = setTimeout(visit, FILTER_DEBOUNCE_MS);
    };

    const reset = () => {
        setRequesting(false);
        apply(emptyDraft(), true);
    };

    // `sync.status` arrives on the same connection as the events; the Inertia prop is the initial
    // value and what the polling fallback refreshes.
    const serverStatus = createMemo(() => stream.sync() ?? props.serverStatus);

    const banner = createMemo(() => {
        const status = serverStatus();

        if (status.ok === false) {
            const failing = status.servers.find((server) => !server.ok);

            return {
                tone: 'danger' as const,
                title: t('events.syncFailing.title'),
                detail: failing?.lastError
                    ? `${failing.server}: ${failing.lastError}`
                    : t('events.syncFailing.detail'),
                moment: status.lastSyncAt,
            };
        }

        if (status.ok === null) {
            return {
                tone: 'neutral' as const,
                title: t('events.syncUnknown.title'),
                detail: t('events.syncUnknown.detail'),
                moment: status.lastSyncAt,
            };
        }

        return null;
    });

    return (
        <AppLayout>
            <section class="space-y-5">
                {/* Not drawn: the page is self-evident, but a screen reader still needs its heading. */}
                <h1 class="sr-only">{t('events.title')}</h1>
                <Show when={page.loading}>
                    <p class="text-xs text-fg-muted" role="status" aria-live="polite">
                        {t('events.loadingMore')}
                    </p>
                </Show>

                <Show when={banner()}>
                    {(status) => (
                        <div
                            class={
                                status().tone === 'danger'
                                    ? 'flex flex-wrap items-center gap-2 rounded-panel border border-danger/40 bg-danger/8 px-3 py-2'
                                    : 'flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface/60 px-3 py-2'
                            }
                            role="status"
                            aria-live="polite"
                        >
                            <Badge tone={status().tone}>{status().title}</Badge>
                            <p class="text-xs text-fg-muted">{status().detail}</p>
                            <Show when={status().moment}>
                                {(moment) => (
                                    <p class="ml-auto text-2xs text-fg-muted">
                                        {t('events.lastSuccess', { moment: formatMoment(moment()) })}
                                    </p>
                                )}
                            </Show>
                        </div>
                    )}
                </Show>

                <Show when={props.filterError}>
                    {(detail) => (
                        <div class="flex items-center gap-2 rounded-panel border border-warning/40 bg-warning/8 px-3 py-2" role="status">
                            <Badge tone="warning">{t('events.urlFilters')}</Badge>
                            <p class="text-xs text-fg-muted">{detail()}</p>
                        </div>
                    )}
                </Show>

                <Link
                    href="/live"
                    class="flex min-h-16 items-center gap-3 rounded-panel border border-accent/40 bg-accent/10 px-4 py-3 transition-colors hover:bg-accent/15"
                >
                    <svg
                        viewBox="0 0 24 24"
                        width="28"
                        height="28"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.75"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        aria-hidden="true"
                        class="shrink-0 text-accent"
                    >
                        <rect x="3" y="6.5" width="12.5" height="11" rx="3" />
                        <path d="m15.5 10.5 5-2.5v8l-5-2.5" />
                    </svg>
                    <span class="min-w-0 flex-1">
                        <span class="block text-base font-semibold text-fg">{t('events.liveCta')}</span>
                        <span class="block text-sm text-fg-muted">{t('events.liveCtaHint')}</span>
                    </span>
                    <span aria-hidden="true" class="text-xl text-accent">
                        ›
                    </span>
                </Link>

                {/* One row from `md` up: the day chips on the left, the full-form toggle pinned right.
                    On a phone the toggle drops below the chips. The full filter form is for people who
                    already know what they want: opening the page should show events, not controls. */}
                <div class="flex flex-col gap-2 md:flex-row md:items-start md:gap-3">
                    <div class="min-w-0 md:flex-1">
                        <QuickFilters draft={draft()} onChange={(next) => apply(next, true)} />
                    </div>

                    <Button
                        variant="ghost"
                        size="sm"
                        class="self-start md:shrink-0 md:self-auto"
                        aria-expanded={filtersOpen()}
                        aria-controls="event-filters"
                        onClick={() => setFiltersOpen(!filtersOpen())}
                    >
                        {filtersOpen() ? t('events.filter.fewerOptions') : t('events.filter.moreOptions')}
                    </Button>
                </div>

                <Show when={filtersOpen()}>
                    <div id="event-filters">
                    <FilterBar
                        draft={draft()}
                        cameras={props.cameras}
                        labels={props.labels}
                        labelCounts={props.counts.labels}
                    onChange={apply}
                    onReset={reset}
                        savedViews={props.savedViews}
                        query={filtersToQuery(filtersFromDraft(draft(), props.filters))}
                        csrfToken={props.csrfToken}
                    />
                    </div>
                </Show>

                <Show when={hoverPreview()}>
                    <div
                        class="flex flex-wrap items-center gap-2 rounded-panel border border-warning/40 bg-warning/8 px-3 py-2"
                        role="status"
                    >
                        <Badge tone="warning">{t('events.hoverPreview')}</Badge>
                        <p class="text-xs text-fg-muted">{hoverPreviewWarning()}</p>
                    </div>
                </Show>

                <Show when={error()}>
                    {(failure) => (
                        <div class="flex flex-wrap items-center gap-3">
                            <ErrorState
                                class="flex-1"
                                title={t('events.loadNextFailed')}
                                message={failure()}
                                onRetry={loadNext}
                            />
                        </div>
                    )}
                </Show>

                <Show when={props.firstPage} fallback={<SkeletonGrid label={t('events.loading')} />}>
                    <Show
                        when={items().length > 0}
                        fallback={
                            <Show when={!page.loading} fallback={<SkeletonGrid label={t('events.loading')} />}>
                                <EmptyState
                                    title={t('events.emptyFiltered.title')}
                                    description={
                                        hasActiveFilters(props.filters)
                                            ? t('events.emptyFiltered.description')
                                            : t('events.emptySync.description')
                                    }
                                    action={
                                        <Show when={!isDraftEmpty(draft())}>
                                            <Button variant="secondary" size="sm" onClick={reset}>
                                                {t('events.resetFilters')}
                                            </Button>
                                        </Show>
                                    }
                                />
                            </Show>
                        }
                    >
                        <EventGrid
                            items={items()}
                            hoverPreview={hoverPreview()}
                            thumbnailTick={stream.thumbnailTick()}
                            describedBy={helpId}
                        />
                    </Show>
                </Show>

                <p id={helpId} class="sr-only">
                    {t('events.keyboardHelp')}
                </p>
                <p class="sr-only" role="status" aria-live="polite">
                    {t('events.loadedAnnounce', { count: items().length })}
                </p>
            </section>
        </AppLayout>
    );
}

/** Day chips, newest first: how many days back from today each one starts. */
const DAY_CHIPS: Array<{ back: number; label: MessageKey }> = [
    { back: 0, label: 'events.day.today' },
    { back: 1, label: 'events.day.yesterday' },
    { back: 2, label: 'events.day.2' },
    { back: 3, label: 'events.day.3' },
];

function boundsForDate(start: Date, open: boolean): { after: string; before: string } {
    const end = new Date(start);
    end.setDate(end.getDate() + 1);

    return {
        after: epochToLocalInput(Math.floor(start.getTime() / 1000)),
        // Only today stays open-ended; every earlier day closes at the next midnight.
        before: open ? '' : epochToLocalInput(Math.floor(end.getTime() / 1000)),
    };
}

function dayBounds(back: number): { after: string; before: string } {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - back);

    return boundsForDate(start, back === 0);
}

/** `YYYY-MM-DD` from a native date input, as a local midnight. */
function parseDateInput(value: string): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

    if (!match) {
        return null;
    }

    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));

    return Number.isNaN(date.getTime()) ? null : date;
}

function toDateInput(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The one question a beginner asks of the list — "when?" — as big tap targets in a swipeable row.
 * Kind and camera filters stay in the full form behind "More options".
 */
function QuickFilters(props: { draft: FilterDraft; onChange: (next: FilterDraft) => void }) {
    const noDay = () => props.draft.after === '' && props.draft.before === '';
    const isDay = (back: number) => {
        const bounds = dayBounds(back);

        return props.draft.after === bounds.after && props.draft.before === bounds.before;
    };

    let picker: HTMLInputElement | undefined;

    /** A single calendar day that none of the chips already names: the one the picker chose. */
    const pickedDay = () => {
        if (noDay() || DAY_CHIPS.some((chip) => isDay(chip.back))) {
            return null;
        }

        const start = props.draft.after === '' ? null : new Date(props.draft.after);

        if (!start || Number.isNaN(start.getTime())) {
            return null;
        }

        start.setHours(0, 0, 0, 0);

        return props.draft.after === boundsForDate(start, false).after &&
            props.draft.before === boundsForDate(start, false).before
            ? start
            : null;
    };

    const openPicker = () => {
        if (!picker) {
            return;
        }

        try {
            picker.showPicker();
        } catch {
            // No `showPicker` (older iOS), or the picker is already open from the tap itself: the
            // transparent input over the chip is what the finger hits, so there is nothing to do.
        }
    };

    return (
        <div
            role="group"
            aria-label={t('events.filter.dayGroup')}
            class="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 [&::-webkit-scrollbar]:hidden"
        >
            <button
                type="button"
                class={chipClass(noDay())}
                aria-pressed={noDay() ? 'true' : 'false'}
                onClick={() => props.onChange({ ...props.draft, after: '', before: '' })}
            >
                {t('events.filter.all')}
            </button>
            <For each={DAY_CHIPS}>
                {(chip) => (
                    <button
                        type="button"
                        class={chipClass(isDay(chip.back))}
                        aria-pressed={isDay(chip.back) ? 'true' : 'false'}
                        onClick={() => props.onChange({ ...props.draft, ...dayBounds(chip.back) })}
                    >
                        {t(chip.label)}
                    </button>
                )}
            </For>
            <span class="relative inline-flex shrink-0">
                <button
                    type="button"
                    class={cx(chipClass(pickedDay() !== null), 'gap-2')}
                    aria-pressed={pickedDay() !== null ? 'true' : 'false'}
                    onClick={openPicker}
                >
                    <Icon name="calendar" class="size-5" />
                    <Show when={pickedDay()} fallback={t('events.day.pick')}>
                        {(day) => formatDate(day().getTime() / 1000)}
                    </Show>
                </button>
                {/* The native calendar: it opens from the chip, so the form field itself stays out of sight. */}
                <input
                    ref={picker}
                    type="date"
                    tabIndex={-1}
                    aria-label={t('events.day.pick')}
                    max={toDateInput(new Date())}
                    value={pickedDay() ? toDateInput(pickedDay() as Date) : ''}
                    class="absolute inset-0 size-full cursor-pointer opacity-0"
                    onClick={openPicker}
                    onChange={(event) => {
                        const date = parseDateInput(event.currentTarget.value);

                        if (!date) {
                            return;
                        }

                        const today = new Date();
                        today.setHours(0, 0, 0, 0);

                        props.onChange({ ...props.draft, ...boundsForDate(date, date.getTime() >= today.getTime()) });
                    }}
                />
            </span>
        </div>
    );
}

function SkeletonGrid(props: { label: string }) {
    return (
        <>
            <p class="sr-only" role="status" aria-live="polite">
                {props.label}
            </p>
            <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
                {Array.from({ length: 6 }, () => (
                    <div class="overflow-hidden rounded-panel border border-line bg-surface">
                        <Skeleton class="aspect-video w-full rounded-none" />
                        <div class="space-y-2 p-3">
                            <Skeleton shape="text" class="w-1/3" />
                            <Skeleton shape="text" class="w-2/3" />
                        </div>
                    </div>
                ))}
            </div>
        </>
    );
}
