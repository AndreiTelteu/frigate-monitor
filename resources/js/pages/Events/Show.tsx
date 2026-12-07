import { Link, usePage } from 'inertia-adapter-solid';
import {
    Show as When,
    createEffect,
    createMemo,
    createResource,
    createSignal,
    onCleanup,
    onMount,
} from 'solid-js';

import HlsPlayer from '../../components/player/HlsPlayer';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import ErrorState from '../../components/ui/ErrorState';
import Skeleton from '../../components/ui/Skeleton';
import AppLayout from '../../layouts/AppLayout';

import {
    eventIdFromUrl,
    fetchRangeManifest,
    fetchReview,
    markerById,
    planNavigation,
    replaceEventUrl,
    seekOffset,
    type NavPlan,
    type RangeManifest,
    type ReviewMarker,
    type ReviewResponse,
} from './detail';

type Props = {
    name?: string;
};

type LoadedManifest = RangeManifest & {
    /** The merged range this manifest covers; `-1` when the event falls back to its own playlist. */
    rangeIndex: number;
    /** `startPosition` for a new Hls instance, in seconds. */
    startAt: number;
};

/** How long an idle prefetch may wait before it runs anyway. */
const PREFETCH_TIMEOUT_MS = 2_000;

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function formatMoment(epoch: number | null): string {
    return epoch === null ? 'in progress' : new Date(epoch * 1000).toLocaleString();
}

function formatDuration(seconds: number): string {
    const minutes = Math.round(seconds / 60);

    return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

/**
 * The review surface: one HLS manifest for a merged range, and Prev/Next that mostly do not load
 * anything.
 *
 * The manifest is created once per range. Moving to an event inside the range writes
 * `video.currentTime` and nothing else; moving outside it swaps `src`/`startAt`, which is the one
 * case that rebuilds the Hls instance (the adapter preserves `playbackRate` and `muted`). The URL
 * is replaced, not pushed, so Back leaves the review instead of walking through every event.
 */
export default function Show() {
    const page = usePage<Props>();
    const sourceId = () => eventIdFromUrl(page.url);

    const [review, { refetch }] = createResource(sourceId, (id) => fetchReview(id));

    const [selected, setSelected] = createSignal<string | null>(null);
    const currentId = () => selected() ?? sourceId();

    const [manifest, setManifest] = createSignal<LoadedManifest | null>(null);
    const [switching, setSwitching] = createSignal(false);
    const [navError, setNavError] = createSignal<string | null>(null);
    const [video, setVideo] = createSignal<HTMLVideoElement | undefined>();
    const [manifestCount, setManifestCount] = createSignal(0);

    const loadedRanges = new Map<number, RangeManifest>();
    const pendingRanges = new Map<number, Promise<RangeManifest | null>>();

    const currentMarker = createMemo<ReviewMarker | null>(() => {
        const data = review();

        return data ? markerById(data.markers, currentId()) : null;
    });

    const navPlan = (direction: -1 | 1): NavPlan => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded) {
            return { kind: 'none' };
        }

        return planNavigation(
            data.markers,
            data.ranges,
            loaded.rangeIndex,
            currentId(),
            direction,
        );
    };

    const prevPlan = createMemo(() => navPlan(-1));
    const nextPlan = createMemo(() => navPlan(1));

    const loadRange = (camera: string, index: number, range: { start: number; end: number }) => {
        const loaded = loadedRanges.get(index);

        if (loaded) {
            return Promise.resolve(loaded);
        }

        const running = pendingRanges.get(index);

        if (running) {
            return running;
        }

        const promise = fetchRangeManifest(camera, range)
            .then((next) => {
                if (next) {
                    loadedRanges.set(index, next);
                }

                return next;
            })
            .finally(() => pendingRanges.delete(index));

        pendingRanges.set(index, promise);

        return promise;
    };

    const prefetch = (data: ReviewResponse, rangeIndex: number, direction: -1 | 1) => {
        const index = rangeIndex + direction;
        const range = data.ranges[index];

        if (!range || loadedRanges.has(index) || pendingRanges.has(index)) {
            return;
        }

        void loadRange(data.camera, index, range).catch(() => undefined);
    };

    let cancelIdle: (() => void) | undefined;

    const whileIdle = (work: () => void) => {
        cancelIdle?.();
        cancelIdle = undefined;

        const idle = (
            window as Window & {
                requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
                cancelIdleCallback?: (handle: number) => void;
            }
        );

        if (typeof idle.requestIdleCallback === 'function') {
            const handle = idle.requestIdleCallback(work, { timeout: PREFETCH_TIMEOUT_MS });
            cancelIdle = () => idle.cancelIdleCallback?.(handle);
            return;
        }

        const timer = setTimeout(work, PREFETCH_TIMEOUT_MS);
        cancelIdle = () => clearTimeout(timer);
    };

    // A new review is a new manifest. In-range moves never touch this effect: they only read
    // `manifest()`, so `src` and `startAt` keep the values of the loaded range.
    createEffect(() => {
        const data = review();

        if (!data) {
            return;
        }

        const clips = data.timelines.auto ?? [];
        const marker = markerById(data.markers, sourceId());

        setSelected(null);
        setNavError(null);

        if (clips.length === 0) {
            setManifest(null);
            return;
        }

        setManifest({
            hlsUrl: data.hlsUrl,
            clips,
            rangeIndex: data.currentRangeIndex ?? -1,
            startAt: seekOffset(marker?.start_time ?? data.range.start, clips),
        });
        setManifestCount((count) => count + 1);
    });

    // Warm the neighbouring ranges while the player sits idle, so the first cross-range Next is a
    // source swap instead of a request the reviewer waits for.
    createEffect(() => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded || loaded.rangeIndex < 0) {
            return;
        }

        whileIdle(() => {
            prefetch(data, loaded.rangeIndex, 1);
            prefetch(data, loaded.rangeIndex, -1);
        });
    });

    onCleanup(() => cancelIdle?.());

    const seekTo = (marker: ReviewMarker) => {
        const element = video();
        const loaded = manifest();

        if (!element || !loaded) {
            return;
        }

        element.currentTime = seekOffset(marker.start_time, loaded.clips);
    };

    const go = async (direction: -1 | 1) => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded || switching()) {
            return;
        }

        const plan = planNavigation(
            data.markers,
            data.ranges,
            loaded.rangeIndex,
            currentId(),
            direction,
        );

        if (plan.kind === 'none') {
            return;
        }

        if (plan.kind === 'unrecorded') {
            setNavError(
                `${plan.event.label} at ${formatMoment(plan.event.start_time)} has no recording in the window.`,
            );
            return;
        }

        setNavError(null);

        if (plan.kind === 'in-range') {
            // The whole point: same manifest, one write, no Hls instance and no Inertia visit.
            seekTo(plan.event);
            setSelected(plan.event.id);
            replaceEventUrl(plan.event.id);
            return;
        }

        setSwitching(true);

        try {
            const next = await loadRange(data.camera, plan.rangeIndex, data.ranges[plan.rangeIndex]);

            if (!next) {
                setNavError('That range has no playable recording.');
                return;
            }

            setManifest({
                hlsUrl: next.hlsUrl,
                clips: next.clips,
                rangeIndex: plan.rangeIndex,
                startAt: seekOffset(plan.event.start_time, next.clips),
            });
            setManifestCount((count) => count + 1);
            setSelected(plan.event.id);
            replaceEventUrl(plan.event.id);
        } catch (error) {
            setNavError(message(error));
        } finally {
            setSwitching(false);
        }
    };

    onMount(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
                return;
            }

            const target = event.target as HTMLElement | null;

            if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
                return;
            }

            if (event.key === ']') {
                event.preventDefault();
                void go(1);
            }

            if (event.key === '[') {
                event.preventDefault();
                void go(-1);
            }
        };

        window.addEventListener('keydown', onKeyDown);
        onCleanup(() => window.removeEventListener('keydown', onKeyDown));
    });

    const position = createMemo(() => {
        const data = review();

        if (!data) {
            return null;
        }

        const index = data.markers.findIndex((marker) => marker.id === currentId());

        return index === -1 ? null : { index: index + 1, total: data.markers.length };
    });

    const rangePosition = createMemo(() => {
        const data = review();
        const loaded = manifest();

        if (!data || !loaded || loaded.rangeIndex < 0) {
            return null;
        }

        return { index: loaded.rangeIndex + 1, total: data.ranges.length };
    });

    return (
        <AppLayout>
            <section class="space-y-4">
                <div class="flex flex-wrap items-center gap-2">
                    <Link
                        href="/events"
                        class="rounded-control border border-line-strong bg-surface-raised px-3 py-1.5 text-sm text-fg hover:bg-surface-overlay"
                    >
                        ← Events
                    </Link>

                    <When when={currentMarker()}>
                        {(marker) => (
                            <>
                                <h1 class="text-2xl font-semibold tracking-tight text-fg">
                                    {marker().label}
                                </h1>
                                <Badge tone="neutral">{review()?.camera}</Badge>
                                <When when={marker().end_time === null}>
                                    <Badge tone="warning">in progress</Badge>
                                </When>
                                <span class="text-sm text-fg-muted">
                                    {formatMoment(marker().start_time)} ·{' '}
                                    {formatMoment(marker().end_time)}
                                </span>
                            </>
                        )}
                    </When>

                    <When when={position()}>
                        {(at) => (
                            <span class="ml-auto text-xs text-fg-subtle">
                                event {at().index} / {at().total}
                            </span>
                        )}
                    </When>
                </div>

                <When
                    when={review()}
                    fallback={
                        <When
                            when={review.error}
                            fallback={
                                <div class="overflow-hidden rounded-panel border border-line bg-surface">
                                    <Skeleton class="aspect-video w-full rounded-none" />
                                </div>
                            }
                        >
                            {(failure) => (
                                <ErrorState
                                    title="Could not load this event"
                                    message={message(failure())}
                                    onRetry={() => void refetch()}
                                    retryLabel="Try again"
                                />
                            )}
                        </When>
                    }
                >
                    {(data) => (
                        <>
                            <When
                                when={manifest()}
                                fallback={
                                    <EmptyState
                                        title="No recording for this event"
                                        description="The event exists, but no recording overlaps it, so there is nothing to play."
                                    />
                                }
                            >
                                {(loaded) => (
                                    <div
                                        class="space-y-3"
                                        data-event-id={currentId()}
                                        data-range-index={loaded().rangeIndex}
                                        data-manifest-switches={manifestCount()}
                                    >
                                        <HlsPlayer
                                            src={loaded().hlsUrl}
                                            startAt={loaded().startAt}
                                            poster={data().posterUrl}
                                            onReady={(element) => setVideo(element)}
                                        />

                                        <div class="flex flex-wrap items-center gap-2">
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                disabled={switchDisabled(prevPlan()) || switching()}
                                                onClick={() => void go(-1)}
                                            >
                                                ◀ Prev event
                                            </Button>
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                disabled={switchDisabled(nextPlan()) || switching()}
                                                onClick={() => void go(1)}
                                            >
                                                Next event ▶
                                            </Button>

                                            <When when={switching()}>
                                                <span class="text-xs text-fg-subtle" role="status">
                                                    loading the next range…
                                                </span>
                                            </When>

                                            <When when={rangePosition()}>
                                                {(at) => (
                                                    <span class="ml-auto text-2xs text-fg-subtle">
                                                        range {at().index} of {at().total}
                                                        <When when={data().ranges[loaded().rangeIndex]}>
                                                            {(range) => (
                                                                <>
                                                                    {' · '}
                                                                    {formatDuration(
                                                                        range().end - range().start,
                                                                    )}
                                                                </>
                                                            )}
                                                        </When>
                                                    </span>
                                                )}
                                            </When>
                                        </div>

                                        <p class="text-2xs text-fg-subtle">
                                            Each merged range loads one manifest. Moving inside it
                                            is an instant seek; `[` and `]` step between events.
                                        </p>

                                        <When when={navError()}>
                                            {(failure) => (
                                                <p
                                                    class="rounded-control border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-fg-muted"
                                                    role="status"
                                                >
                                                    {failure()}
                                                </p>
                                            )}
                                        </When>

                                        <p class="font-mono text-2xs text-fg-subtle">
                                            {data().hlsUrl}
                                        </p>
                                    </div>
                                )}
                            </When>
                        </>
                    )}
                </When>
            </section>
        </AppLayout>
    );
}

/** Only the ends of the list and an unrecorded neighbour disable a button. */
function switchDisabled(plan: NavPlan): boolean {
    return plan.kind === 'none' || plan.kind === 'unrecorded';
}
