import { createWindowVirtualizer } from '@tanstack/solid-virtual';
import { Link } from 'inertia-adapter-solid';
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
import LabelBadge from '../../components/ui/LabelBadge';
import { cx } from '../../lib/classes';
import type { EventCardData } from '../../lib/events';
import { labelDisplayName } from '../../lib/labels';

import { GRID_GAP, rowCountFor, rowHeightFor, rowRangeFor, columnsForWidth } from './grid';

export type EventGridProps = {
    items: EventCardData[];
};

const CARD =
    'group block overflow-hidden rounded-panel border border-line bg-surface outline-none ' +
    'transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent ' +
    'focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function formatTime(epoch: number): string {
    return time.format(new Date(epoch * 1000));
}

function formatDuration(start: number, end: number | null): string {
    if (end === null) {
        return 'in progress';
    }

    const seconds = Math.max(1, Math.round(end - start));

    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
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

    const columns = createMemo(() => columnsForWidth(width()));
    const rowHeight = createMemo(() => rowHeightFor(width(), columns()));
    const rows = createMemo(() => rowCountFor(props.items.length, columns()));

    const virtualizer = createWindowVirtualizer({
        get count() {
            return rows();
        },
        estimateSize: () => rowHeight(),
        overscan: 2,
        get scrollMargin() {
            return margin();
        },
    });

    createEffect(() => {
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
        };

        measure();

        const observer = new ResizeObserver(measure);
        observer.observe(container!);
        // The filter bar above the grid can change height without resizing the grid container.
        observer.observe(document.body);
        window.addEventListener('resize', measure);

        onCleanup(() => {
            observer.disconnect();
            window.removeEventListener('resize', measure);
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
        virtualizer.scrollToIndex(Math.floor(index / columns()), { align: 'auto' });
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
    const roving = createMemo(() => {
        const total = props.items.length;

        if (total === 0) {
            return -1;
        }

        const rendered = virtualizer.getVirtualItems();
        const current = active();

        if (rendered.length === 0) {
            return Math.min(current, total - 1);
        }

        const first = rendered[0].index * columns();
        const last = Math.min(total - 1, (rendered[rendered.length - 1].index + 1) * columns() - 1);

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
            aria-label="Event results"
            class="relative outline-none"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
            <For each={virtualizer.getVirtualItems()}>
                {(row) => {
                    const [start, end] = rowRangeFor(props.items.length, row.index, columns());
                    const cards = () => props.items.slice(start, end);

                    return (
                        <div
                            class="absolute inset-x-0 top-0 grid"
                            style={{
                                height: `${row.size}px`,
                                transform: `translateY(${row.start - margin()}px)`,
                                gap: `${GRID_GAP}px`,
                                'grid-template-columns': `repeat(${columns()}, minmax(0, 1fr))`,
                            }}
                        >
                            <Index each={cards()}>
                                {(item, offset) => {
                                    const index = () => start + offset;

                                    return (
                                        <EventCard
                                            event={item()}
                                            index={index()}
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
                }}
            </For>
        </div>
    );
}

type EventCardProps = {
    event: EventCardData;
    index: number;
    tabIndex: number;
    height: number;
    onFocus: () => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onMountCard: (index: number, element: HTMLAnchorElement) => void;
    onUnmountCard: (index: number, element: HTMLAnchorElement) => void;
};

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

    const score = () => (props.event.top_score === null ? null : props.event.top_score.toFixed(2));

    return (
        <Link
            ref={element}
            href={`/events/${props.event.id}`}
            preserveState
            tabIndex={props.tabIndex}
            onFocus={props.onFocus}
            onKeyDown={props.onKeyDown}
            class={CARD}
            style={{ height: `${props.height}px` }}
        >
            <div class="aspect-video w-full overflow-hidden bg-surface-raised">
                <Show
                    when={props.event.thumbnailUrl}
                    fallback={
                        <div class="flex h-full items-center justify-center text-2xs text-fg-subtle">
                            no thumbnail
                        </div>
                    }
                >
                    <img
                        src={props.event.thumbnailUrl}
                        alt={`${props.event.camera} ${labelDisplayName(props.event.label)}`}
                        width="640"
                        height="360"
                        loading="lazy"
                        decoding="async"
                        class="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                        onError={(event) => {
                            event.currentTarget.style.visibility = 'hidden';
                        }}
                    />
                </Show>
            </div>

            <div class="flex h-20 flex-col gap-1 overflow-hidden px-3 py-2">
                <div class="flex items-center justify-between gap-2">
                    <LabelBadge label={props.event.label} class="truncate" />
                    <Show when={props.event.end_time === null}>
                        <Badge tone="warning">live</Badge>
                    </Show>
                </div>
                <p class="truncate text-xs text-fg-muted">
                    {props.event.camera} · {formatTime(props.event.start_time)}
                </p>
                <p class={cx('truncate text-2xs text-fg-subtle')}>
                    {formatDuration(props.event.start_time, props.event.end_time)}
                    <Show when={score() !== null}> {` · score ${score()}`}</Show>
                    <Show when={props.event.has_clip}> {' · clip'}</Show>
                </p>
            </div>
        </Link>
    );
}
