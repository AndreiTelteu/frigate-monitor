import { createWindowVirtualizer } from '@tanstack/solid-virtual';
import { Link } from 'inertia-adapter-solid';
import { Dynamic } from 'solid-js/web';
import {
    createEffect,
    createMemo,
    createSignal,
    For,
    Index,
    onCleanup,
    onMount,
    Show,
} from 'solid-js';

import Badge from '../../components/ui/Badge';
import Thumbnail from '../../components/ui/Thumbnail';
import type { EventCardData } from '../../lib/events';
import { isLiveEvent } from '../../lib/events-store';
import { labelName } from '../../lib/labels';
import { hasPriority, liveThumbnailUrl } from '../../lib/thumbnails';
import { formatFriendlyDay, formatHour, formatNumber, t } from '../../i18n';

import { warmReview } from './detail';

import {
    GRID_GAP,
    HEADER_HEIGHT,
    buildRows,
    columnsForWidth,
    rowHeightFor,
    rowSizeFor,
    type GridRow,
} from './grid';

export type EventGridProps = {
    items: EventCardData[];
    /** Off by default; enabling it makes every hover start an ffmpeg job on the NVR. */
    hoverPreview?: boolean;
    /** The store's cache-buster: a live card's thumbnail URL changes with every tick. */
    thumbnailTick?: number;
    /** Id of the visible keyboard hint, so the results region explains itself on focus. */
    describedBy?: string;
};

const CARD =
    'group relative block overflow-hidden rounded-control border border-line bg-surface outline-none ' +
    'transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent ' +
    'focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

function formatDuration(start: number, end: number | null): string {
    if (end === null) {
        return t('time.inProgress');
    }

    const seconds = Math.max(1, Math.round(end - start));

    return seconds < 60
        ? `${formatNumber(seconds)}s`
        : `${formatNumber(Math.floor(seconds / 60))}m ${formatNumber(seconds % 60)}s`;
}

/**
 * A 16:9 review grid over a window virtualizer.
 *
 * The window is the scroll element, so Inertia's per-history-entry scroll restoration keeps working
 * across `/events/:id` and back: no nested scroll container to lose position in.
 */
export default function EventGrid(props: EventGridProps) {
    let container: HTMLDivElement | undefined;
    const [width, setWidth] = createSignal(1200);
    const [margin, setMargin] = createSignal(0);
    const [active, setActive] = createSignal(0);
    const refs = new Map<number, HTMLAnchorElement>();

    const [stickTop, setStickTop] = createSignal(0);
    const [scrollY, setScrollY] = createSignal(0);

    const columns = createMemo(() => columnsForWidth(width()));
    const rowHeight = createMemo(() => rowHeightFor(width(), columns()));
    const rows = createMemo(() =>
        buildRows(
            props.items.map((item) => item.start_time),
            columns(),
        ),
    );

    /** Every row's top edge inside the container, from the fixed row sizes. */
    const offsets = createMemo(() => {
        const height = rowHeight();
        let top = 0;

        return rows().map((row) => {
            const start = top;
            top += rowSizeFor(row, height);

            return start;
        });
    });

    /** The day headers with their top edge, for the sticky copy. */
    const headers = createMemo(() =>
        rows().flatMap((row, index) =>
            row.kind === 'header' ? [{ epoch: row.epoch, top: offsets()[index] }] : [],
        ),
    );

    /** The header whose own row has scrolled up under the app header: it is the one to pin. */
    const pinned = createMemo(() => {
        const line = scrollY() + stickTop() - margin();
        let found: { epoch: number; top: number } | null = null;

        for (const header of headers()) {
            if (header.top <= line) {
                found = header;
            } else {
                break;
            }
        }

        return found;
    });

    const virtualizer = createWindowVirtualizer({
        get count() {
            return rows().length;
        },
        estimateSize: (index) => {
            const row = rows()[index];

            return row ? rowSizeFor(row, rowHeight()) : rowHeight();
        },
        overscan: 2,
        get scrollMargin() {
            return margin();
        },
    });

    createEffect(() => {
        rows();
        rowHeight();
        virtualizer.measure();
    });

    onMount(() => {
        const measure = () => {
            if (!container) {
                return;
            }

            setWidth(container.clientWidth);
            setMargin(container.getBoundingClientRect().top + window.scrollY);
            setStickTop(document.querySelector('header')?.getBoundingClientRect().height ?? 0);
        };

        const onScroll = () => setScrollY(window.scrollY);

        measure();
        onScroll();

        const observer = new ResizeObserver(measure);
        observer.observe(container!);
        // The filter bar above the grid can change height without resizing the grid container.
        observer.observe(document.body);
        window.addEventListener('resize', measure);
        window.addEventListener('scroll', onScroll, { passive: true });

        onCleanup(() => {
            observer.disconnect();
            window.removeEventListener('resize', measure);
            window.removeEventListener('scroll', onScroll);
        });
    });

    createEffect(() => {
        const total = props.items.length;

        setActive((current) => {
            if (total === 0) {
                return 0;
            }

            return Math.min(current, total - 1);
        });
    });

    const focusWhenMounted = (index: number, attempts = 8) => {
        requestAnimationFrame(() => {
            const element = refs.get(index);

            if (element) {
                element.focus({ preventScroll: true });

                return;
            }

            if (attempts > 0) {
                focusWhenMounted(index, attempts - 1);
            }
        });
    };

    const focusCard = (index: number) => {
        setActive(index);

        const target = rows().findIndex(
            (row) => row.kind === 'cards' && index >= row.start && index < row.end,
        );

        if (target !== -1) {
            virtualizer.scrollToIndex(target, { align: 'auto' });
        }

        focusWhenMounted(index);
    };

    const onKeyDown = (event: KeyboardEvent, index: number) => {
        const total = props.items.length;
        const perRow = columns();
        let next: number;

        switch (event.key) {
            case 'ArrowRight':
                next = index + 1;
                break;
            case 'ArrowLeft':
                next = index - 1;
                break;
            case 'ArrowDown':
                next = index + perRow;
                break;
            case 'ArrowUp':
                next = index - perRow;
                break;
            case 'Home':
                next = 0;
                break;
            case 'End':
                next = total - 1;
                break;
            default:
                return;
        }

        event.preventDefault();

        if (next >= 0 && next < total) {
            focusCard(next);
        }
    };

    /**
     * The single tab stop: the active card when it is on screen, otherwise the first card of the
     * first rendered row. Without this, scrolling past the active card would leave the grid with no
     * tabbable card and Tab would skip the whole list.
     */
    const thumbnailTick = () => props.thumbnailTick ?? 0;

    const roving = createMemo(() => {
        const total = props.items.length;

        if (total === 0) {
            return -1;
        }

        const current = active();
        const drawn = virtualizer
            .getVirtualItems()
            .map((item) => rows()[item.index])
            .filter((row): row is Extract<GridRow, { kind: 'cards' }> => row?.kind === 'cards');

        if (drawn.length === 0) {
            return Math.min(current, total - 1);
        }

        const first = drawn[0].start;
        const last = drawn[drawn.length - 1].end - 1;

        return current >= first && current <= last ? current : first;
    });

    const register = (index: number, element: HTMLAnchorElement) => {
        refs.set(index, element);
    };

    const unregister = (index: number, element: HTMLAnchorElement) => {
        if (refs.get(index) === element) {
            refs.delete(index);
        }

        if (document.activeElement === element) {
            container?.focus({ preventScroll: true });
        }
    };

    return (
        <div
            ref={container}
            tabIndex={-1}
            role="region"
            aria-label={t('events.results')}
            aria-describedby={props.describedBy}
            class="relative outline-none"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
            {/* The pinned day: a zero-height sticky anchor under the app header, so the copy below
                takes over exactly where the real heading scrolls out. */}
            <div class="sticky z-10 h-0" style={{ top: `${stickTop()}px` }} aria-hidden="true">
                <Show when={pinned()}>
                    {(header) => <DayHeading epoch={header().epoch} pinned />}
                </Show>
            </div>

            <For each={virtualizer.getVirtualItems()}>
                {(row) => {
                    // Both the column count and the item list change while a row is mounted: a
                    // breakpoint resize rewrites every slice, and the stream can insert a row. The
                    // row therefore has to stay reactive; reading it once leaves cards in the
                    // wrong row (and duplicates them) after the first measurement.
                    // Only the row's kind is tracked: `rows()` is rebuilt for every feed update, and
                    // keying on the row object would remount every card (and reload its image).
                    const isCards = createMemo(() => rows()[row.index]?.kind === 'cards');
                    const headerEpoch = () => {
                        const current = rows()[row.index];

                        return current?.kind === 'header' ? current.epoch : 0;
                    };

                    return (
                        <Show
                            when={isCards()}
                            fallback={
                                // Above the pinned copy (z-10), below the app header (z-30): the next
                                // day's heading slides over the current one instead of under it.
                                <div
                                    class="absolute inset-x-0 top-0 z-20"
                                    style={{
                                        height: `${row.size}px`,
                                        transform: `translateY(${row.start - margin()}px)`,
                                    }}
                                >
                                    {/* Once this heading is the pinned one, the pinned copy shows it: the
                                        real row keeps scrolling up, and two copies would be seen sliding
                                        away toward the app header. */}
                                    <div classList={{ invisible: pinned()?.top === offsets()[row.index] }}>
                                        <DayHeading epoch={headerEpoch()} />
                                    </div>
                                </div>
                            }
                        >
                            {(() => {
                                const cards = () => {
                                    const current = rows()[row.index];

                                    return current?.kind === 'cards'
                                        ? props.items.slice(current.start, current.end)
                                        : [];
                                };
                                const first = () => {
                                    const current = rows()[row.index];

                                    return current?.kind === 'cards' ? current.start : 0;
                                };

                                return (
                                    <div
                                        class="absolute inset-x-0 top-0 grid"
                                        style={{
                                            height: `${row.size}px`,
                                            transform: `translateY(${row.start - margin()}px)`,
                                            gap: `${GRID_GAP}px`,
                                            'grid-template-columns': `repeat(${columns()}, minmax(0, 1fr))`,
                                            // The virtualizer already skips off-screen rows; this also lets
                                            // the browser skip the overscan rows it did render.
                                            'content-visibility': 'auto',
                                        }}
                                    >
                                        <Index each={cards()}>
                                            {(item, offset) => {
                                                const index = () => first() + offset;

                                                return (
                                                    <EventCard
                                                        event={item()}
                                                        index={index()}
                                                        hoverPreview={props.hoverPreview ?? false}
                                                        thumbnailTick={thumbnailTick()}
                                                        tabIndex={roving() === index() ? 0 : -1}
                                                        onFocus={() => setActive(index())}
                                                        onKeyDown={(event) => onKeyDown(event, index())}
                                                        onMountCard={register}
                                                        onUnmountCard={unregister}
                                                        height={Math.max(0, row.size - GRID_GAP)}
                                                    />
                                                );
                                            }}
                                        </Index>
                                    </div>
                                );
                            })()}
                        </Show>
                    );
                }}
            </For>
        </div>
    );
}

/** "Azi" / "Ieri" / "luni, 7 decembrie". The pinned copy is decorative: the real heading is the one read. */
function DayHeading(props: { epoch: number; pinned?: boolean }) {
    const Tag = props.pinned ? 'div' : 'h2';

    return (
        <Dynamic
            component={Tag}
            class="absolute inset-x-0 top-0 flex items-end bg-canvas pb-2 text-xl font-semibold tracking-tight text-fg first-letter:uppercase"
            style={{ height: `${HEADER_HEIGHT}px` }}
        >
            {formatFriendlyDay(props.epoch)}
        </Dynamic>
    );
}

type EventCardProps = {
    event: EventCardData;
    index: number;
    hoverPreview: boolean;
    thumbnailTick: number;
    tabIndex: number;
    height: number;
    onFocus: () => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onMountCard: (index: number, element: HTMLAnchorElement) => void;
    onUnmountCard: (index: number, element: HTMLAnchorElement) => void;
};

const LIVE_BOX = 'relative h-full w-full overflow-hidden bg-surface-raised';
const LIVE_PLACEHOLDER = 'flex h-full w-full items-center justify-center text-2xs text-fg-muted';
const LIVE_IMAGE =
    'h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]';

/**
 * The thumbnail of a running event.
 *
 * `Thumbnail` derives its URL from the event id alone, which is what keeps it cacheable for a
 * finished event; a live one is rewritten by Frigate, so its URL has to change with the store's
 * `thumbnailTick`. Hover previews stay off here for the same reason they are off everywhere else.
 *
 * The image is decorative inside the card link: the caption below already names the camera and the
 * label, so an alt text here would only make a screen reader say the same thing twice.
 */
function LiveThumbnail(props: { eventId: string; index: number; tick: number }) {
    const [failedSource, setFailedSource] = createSignal('');
    const src = () => liveThumbnailUrl(props.eventId, props.tick);
    const failed = () => src() !== '' && failedSource() === src();
    const visible = () => src() !== '' && !failed();

    return (
        <div class={LIVE_BOX}>
            <Show
                when={visible()}
                fallback={
                    <div class={LIVE_PLACEHOLDER} aria-hidden="true">
                        {t('events.card.noThumbnail')}
                    </div>
                }
            >
                <img
                    src={src()}
                    alt=""
                    width="640"
                    height="360"
                    loading={hasPriority(props.index) ? 'eager' : 'lazy'}
                    decoding="async"
                    fetchpriority={hasPriority(props.index) ? 'high' : undefined}
                    class={LIVE_IMAGE}
                    onError={() => setFailedSource(src())}
                />
            </Show>
        </div>
    );
}

function EventCard(props: EventCardProps) {
    let element: HTMLAnchorElement | undefined;

    onMount(() => {
        if (element) {
            props.onMountCard(props.index, element);
        }
    });

    onCleanup(() => {
        if (element) {
            props.onUnmountCard(props.index, element);
        }
    });

    const live = () => isLiveEvent(props.event);

    return (
        <Link
            ref={element}
            href={`/events/${props.event.id}`}
            preserveState
            tabIndex={props.tabIndex}
            // The playback body can already be on its way while the visit is still being answered.
            // A finger landing may be the start of a scroll, so touch waits for the lift (a scroll
            // ends in `pointercancel`, never in `pointerup`); a mouse press is always an intent.
            // A live event has no playback yet, so there is nothing to ask for.
            onPointerDown={(pointer) => {
                if (pointer.button === 0 && pointer.pointerType !== 'touch' && !live()) {
                    warmReview(props.event.id);
                }
            }}
            onPointerUp={(pointer) => {
                if (pointer.button === 0 && pointer.pointerType === 'touch' && !live()) {
                    warmReview(props.event.id);
                }
            }}
            onFocus={props.onFocus}
            onKeyDown={props.onKeyDown}
            class={CARD}
            style={{ height: `${props.height}px` }}
        >
            <Show
                when={live()}
                fallback={
                    // Decorative: the caption below is the card's name, so an alt would repeat it.
                    <Thumbnail
                        eventId={props.event.id}
                        alt=""
                        index={props.index}
                        class="aspect-auto! h-full"
                        hoverPreview={props.hoverPreview}
                    />
                }
            >
                <LiveThumbnail
                    eventId={props.event.id}
                    index={props.index}
                    tick={props.thumbnailTick}
                />
            </Show>

            <div class="on-media pointer-events-none absolute inset-x-0 bottom-0 flex flex-col gap-0.5 bg-gradient-to-t from-black/85 via-black/55 to-transparent px-2.5 pt-8 pb-2">
                <span class="sr-only">{labelName(props.event.label)} </span>
                <p class="truncate text-sm font-semibold text-white">
                    {formatHour(props.event.start_time)}
                </p>
                <p class="truncate text-xs text-white/80">
                    {props.event.camera} · {formatDuration(props.event.start_time, props.event.end_time)}
                </p>
            </div>
            <Show when={live()}>
                <Badge tone="warning" class="on-media absolute top-2 left-2 bg-black/60">
                    {t('events.card.live')}
                </Badge>
            </Show>
        </Link>
    );
}
