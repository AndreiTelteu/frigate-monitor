import { router } from 'inertia-adapter-solid';
import {
    createEffect,
    createMemo,
    createResource,
    createSignal,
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
    hasActiveFilters,
    type EventCardData,
    type EventPage,
    type EventPageProps,
    type EventFilters,
} from '../../lib/events';
import { LruCache } from '../../lib/lru';
import { HOVER_PREVIEW_ENABLED, HOVER_PREVIEW_WARNING } from '../../lib/thumbnails';

import EventGrid from './EventGrid';
import FilterBar from './FilterBar';
import { draftFromFilters, emptyDraft, filtersFromDraft, isDraftEmpty, type FilterDraft } from './filters';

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

function formatMoment(epoch: number): string {
    return new Date(epoch * 1000).toLocaleString();
}

export default function Index(props: EventPageProps) {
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
    const items = createMemo(() => {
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
                    only: ['filters', 'firstPage', 'counts'],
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

    const banner = createMemo(() => {
        const status = props.serverStatus;

        if (status.ok === false) {
            const failing = status.servers.find((server) => !server.ok);

            return {
                tone: 'danger' as const,
                title: 'Frigate sync is failing',
                detail: failing?.lastError
                    ? `${failing.server}: ${failing.lastError}`
                    : 'The last sync cycle did not finish cleanly.',
                moment: status.lastSyncAt,
            };
        }

        if (status.ok === null) {
            return {
                tone: 'neutral' as const,
                title: 'Sync status unknown',
                detail:
                    'No sync cycle has reported in this process yet, so new events may be missing.',
                moment: status.lastSyncAt,
            };
        }

        return null;
    });

    return (
        <AppLayout>
            <section class="space-y-4">
                <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h1 class="text-2xl font-semibold tracking-tight text-fg">Events</h1>
                    <p class="text-sm text-fg-muted">
                        {props.counts.total} matching · {items().length} loaded
                    </p>
                    <Show when={page.loading}>
                        <span class="text-xs text-fg-subtle" role="status">
                            loading more…
                        </span>
                    </Show>
                </header>

                <Show when={banner()}>
                    {(status) => (
                        <div
                            class={
                                status().tone === 'danger'
                                    ? 'flex flex-wrap items-center gap-2 rounded-panel border border-danger/40 bg-danger/8 px-3 py-2'
                                    : 'flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface/60 px-3 py-2'
                            }
                            role={status().tone === 'danger' ? 'alert' : 'status'}
                        >
                            <Badge tone={status().tone}>{status().title}</Badge>
                            <p class="text-xs text-fg-muted">{status().detail}</p>
                            <Show when={status().moment}>
                                {(moment) => (
                                    <p class="ml-auto text-2xs text-fg-subtle">
                                        last success {formatMoment(moment())}
                                    </p>
                                )}
                            </Show>
                        </div>
                    )}
                </Show>

                <Show when={props.filterError}>
                    {(detail) => (
                        <div class="flex items-center gap-2 rounded-panel border border-warning/40 bg-warning/8 px-3 py-2" role="status">
                            <Badge tone="warning">URL filters</Badge>
                            <p class="text-xs text-fg-muted">{detail()}</p>
                        </div>
                    )}
                </Show>

                <FilterBar
                    draft={draft()}
                    cameras={props.cameras}
                    labels={props.labels}
                    labelCounts={props.counts.labels}
                    onChange={apply}
                    onReset={reset}
                />

                <Show when={HOVER_PREVIEW_ENABLED}>
                    <div
                        class="flex flex-wrap items-center gap-2 rounded-panel border border-warning/40 bg-warning/8 px-3 py-2"
                        role="status"
                    >
                        <Badge tone="warning">Hover previews</Badge>
                        <p class="text-xs text-fg-muted">{HOVER_PREVIEW_WARNING}</p>
                    </div>
                </Show>

                <Show when={error()}>
                    {(failure) => (
                        <div class="flex flex-wrap items-center gap-3">
                            <ErrorState
                                class="flex-1"
                                title="Could not load the next page"
                                message={failure()}
                                onRetry={loadNext}
                            />
                        </div>
                    )}
                </Show>

                <Show when={props.firstPage} fallback={<SkeletonGrid />}>
                    <Show
                        when={items().length > 0}
                        fallback={
                            <Show
                                when={!page.loading}
                                fallback={<SkeletonGrid />}
                            >
                                <EmptyState
                                    title="No events match these filters"
                                    description={
                                        hasActiveFilters(props.filters)
                                            ? 'Try widening the time range, another camera, or reset the filters.'
                                            : 'The sync has not written any events yet.'
                                    }
                                    action={
                                        <Show when={!isDraftEmpty(draft())}>
                                            <Button variant="secondary" size="sm" onClick={reset}>
                                                Reset filters
                                            </Button>
                                        </Show>
                                    }
                                />
                            </Show>
                        }
                    >
                        <EventGrid items={items()} hoverPreview={HOVER_PREVIEW_ENABLED} />
                    </Show>
                </Show>

                <p class="text-2xs text-fg-subtle">
                    Arrow keys move between cards, Enter opens the event, Tab enters and leaves the
                    grid.
                </p>
                <p class="sr-only" role="status" aria-live="polite">
                    {items().length} events loaded
                </p>
            </section>
        </AppLayout>
    );
}

function SkeletonGrid() {
    return (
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
    );
}
