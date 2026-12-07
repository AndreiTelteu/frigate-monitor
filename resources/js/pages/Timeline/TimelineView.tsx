import { router } from 'inertia-adapter-solid';
import { For, Show, createMemo, createUniqueId, onMount } from 'solid-js';

import Icon from '../../components/player/icons';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import LabelIcon from '../../components/ui/LabelIcon';
import { labelColor, labelName } from '../../lib/labels';
import { t } from '../../i18n';

import {
    HOUR_SECONDS,
    eventUrl,
    formatClock,
    formatDay,
    formatDuration,
    formatHour,
    hourRows,
    latestDay,
    markerBox,
    markerDuration,
    markerTooltip,
    neighborDay,
    segmentBox,
    timelineUrl,
    type Box,
    type Coverage,
    type Gap,
    type Marker,
    type Span,
    type Window,
} from './timeline';

export type TimelineCamera = {
    name: string;
    friendlyName: string | null;
};

export type TimelinePageProps = {
    camera: string;
    day: string;
    coverage: Coverage;
    markers: Marker[];
    recordingsSummary: string[];
    cameras: TimelineCamera[];
    selectedEvent: string | null;
    error: string | null;
};

const ROUND_BUTTON =
    'grid size-12 shrink-0 place-items-center rounded-full border border-line-strong bg-surface-raised ' +
    'text-fg transition-colors hover:bg-surface-overlay disabled:pointer-events-none disabled:opacity-35 ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

function localIsoDay(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "Azi", "Ieri", or the full date: a day is something people name, not an ISO string. */
function dayName(day: string, startEpoch: number): string {
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

    if (day === localIsoDay(now)) {
        return t('time.today');
    }

    if (day === localIsoDay(yesterday)) {
        return t('time.yesterday');
    }

    return formatDay(startEpoch);
}

function pct(value: number): string {
    return `${value}%`;
}

/** Recording and gap bars over one window, drawn as SVG so they scale with their container. */
function CoverageBar(props: {
    window: Window;
    spans: readonly Span[];
    gaps: readonly Gap[];
    markers: readonly Marker[];
    height: number;
    markerHeight?: number;
}) {
    const spans = createMemo(() =>
        props.spans
            .map((span) => ({ span, box: segmentBox(span.start_time, span.end_time, props.window) }))
            .filter((entry): entry is { span: Span; box: Box } => entry.box !== null),
    );
    const gaps = createMemo(() =>
        props.gaps
            .map((gap) => ({ gap, box: segmentBox(gap.start_time, gap.end_time, props.window) }))
            .filter((entry): entry is { gap: Gap; box: Box } => entry.box !== null),
    );
    const ticks = createMemo(() =>
        props.markers
            .map((marker) => ({ marker, box: markerBox(marker, props.window) }))
            .filter((entry): entry is { marker: Marker; box: Box } => entry.box !== null),
    );

    const hatch = `hatch-${createUniqueId()}`;

    return (
        <svg
            class="block w-full overflow-hidden rounded-[6px] bg-surface-raised"
            height={props.height}
            aria-hidden="true"
        >
            <defs>
                <pattern id={hatch}width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <path d="M0 0v6" stroke="var(--color-line-strong)" stroke-width="1.5" />
                </pattern>
            </defs>

            <For each={gaps()}>
                {(entry) => (
                    <rect
                        data-gap={`${entry.gap.start_time}-${entry.gap.end_time}`}
                        x={pct(entry.box.left)}
                        width={pct(entry.box.width)}
                        height="100%"
                        fill={`url(#${hatch})`}
                    />
                )}
            </For>

            <For each={spans()}>
                {(entry) => (
                    <rect
                        data-span={`${entry.span.start_time}-${entry.span.end_time}`}
                        x={pct(entry.box.left)}
                        width={pct(entry.box.width)}
                        height="100%"
                        fill="var(--color-success)"
                        fill-opacity="0.32"
                    />
                )}
            </For>

            <For each={ticks()}>
                {(entry) => (
                    <rect
                        x={pct(entry.box.left)}
                        width={pct(Math.max(entry.box.width, 0.6))}
                        y={props.markerHeight === undefined ? 0 : props.height - props.markerHeight}
                        height={props.markerHeight ?? props.height}
                        rx="1"
                        fill={labelColor(entry.marker.label)}
                    />
                )}
            </For>
        </svg>
    );
}

export default function TimelineView(props: TimelinePageProps) {
    const range = () => props.coverage.range;
    const hasRecordings = () => props.coverage.spans.length > 0;
    const rows = createMemo(() => hourRows(range(), props.coverage.spans, props.markers));

    const previousDay = createMemo(() => neighborDay(props.recordingsSummary, props.day, -1));
    const nextDay = createMemo(() => neighborDay(props.recordingsSummary, props.day, 1));
    const newestDay = createMemo(() => latestDay(props.recordingsSummary));

    const cameraName = (name: string) =>
        props.cameras.find((option) => option.name === name)?.friendlyName ?? name;

    const go = (camera: string, day: string) => {
        router.get(timelineUrl(camera, day), {}, { preserveState: true, preserveScroll: true });
    };

    const scrollToHour = (epoch: number) => {
        const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-hour-row]'));

        if (targets.length === 0) {
            return;
        }

        let best = targets[0];
        let distance = Number.POSITIVE_INFINITY;

        for (const target of targets) {
            const hour = Number(target.dataset.hourRow);
            const gap = Math.abs(hour + HOUR_SECONDS / 2 - epoch);

            if (gap < distance) {
                best = target;
                distance = gap;
            }
        }

        best.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    };

    // A link from an event page lands on the hour that holds that event.
    onMount(() => {
        const wanted = props.selectedEvent;

        if (!wanted) {
            return;
        }

        const marker = props.markers.find((entry) => entry.id === wanted);

        if (marker) {
            queueMicrotask(() => scrollToHour(marker.start_time));
        }
    });

    return (
        <section class="space-y-5">
            <header class="space-y-1">
                <h1 class="text-2xl font-semibold tracking-tight text-fg">{t('timeline.title')}</h1>
                <p class="text-base text-fg-muted">{t('timeline.subtitle')}</p>
            </header>

            <div
                class="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0 [&::-webkit-scrollbar]:hidden"
                role="group"
                aria-label={t('timeline.cameras')}
            >
                <For each={props.cameras}>
                    {(camera) => {
                        const active = () => camera.name === props.camera;

                        return (
                            <button
                                type="button"
                                class="inline-flex h-12 shrink-0 items-center gap-2 rounded-full border px-4 text-base font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                classList={{
                                    'border-accent bg-accent text-accent-fg': active(),
                                    'border-line-strong bg-surface-raised text-fg hover:bg-surface-overlay':
                                        !active(),
                                }}
                                aria-pressed={active()}
                                onClick={() => go(camera.name, props.day)}
                            >
                                <Icon name="camera" class="size-5" />
                                {camera.friendlyName ?? camera.name}
                            </button>
                        );
                    }}
                </For>
            </div>

            <div class="flex items-center gap-2" role="group" aria-label={t('timeline.day')}>
                <button
                    type="button"
                    class={ROUND_BUTTON}
                    aria-label={t('timeline.previousDay')}
                    disabled={previousDay() === null}
                    onClick={() => {
                        const day = previousDay();

                        if (day) {
                            go(props.camera, day);
                        }
                    }}
                >
                    <Icon name="chevronLeft" />
                </button>

                {/* The native picker sits invisibly over the label, so tapping the day opens it. */}
                <div class="relative flex min-h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-full border border-line-strong bg-surface px-4">
                    <Icon name="calendar" class="size-5 shrink-0 text-fg-muted" />
                    <span class="truncate text-lg font-semibold text-fg">
                        {dayName(props.day, range().start)}
                    </span>
                    <Show when={dayName(props.day, range().start) === t('time.today') || dayName(props.day, range().start) === t('time.yesterday')}>
                        <span class="hidden truncate text-base text-fg-muted sm:inline">
                            {formatDay(range().start)}
                        </span>
                    </Show>
                    <select
                        class="absolute inset-0 size-full cursor-pointer opacity-0"
                        aria-label={t('timeline.dayWithRecordings')}
                        value={props.day}
                        onChange={(event) => go(props.camera, event.currentTarget.value)}
                    >
                        <Show when={!props.recordingsSummary.includes(props.day)}>
                            <option value={props.day} selected={true}>
                                {props.day}
                            </option>
                        </Show>
                        <For each={[...props.recordingsSummary].sort().reverse()}>
                            {(day) => (
                                <option value={day} selected={day === props.day}>
                                    {day}
                                </option>
                            )}
                        </For>
                    </select>
                </div>

                <button
                    type="button"
                    class={ROUND_BUTTON}
                    aria-label={t('timeline.nextDay')}
                    disabled={nextDay() === null}
                    onClick={() => {
                        const day = nextDay();

                        if (day) {
                            go(props.camera, day);
                        }
                    }}
                >
                    <Icon name="chevronRight" />
                </button>
            </div>

            <Show when={props.error}>
                {(detail) => (
                    <p
                        class="rounded-control border border-warning/40 bg-warning/8 px-3 py-2 text-sm text-fg-muted"
                        role="status"
                    >
                        {t('timeline.nvrError', { detail: detail() })}
                    </p>
                )}
            </Show>

            <Show when={hasRecordings()}>
                <div class="space-y-2">
                    <div class="flex items-baseline justify-between gap-3">
                        <p class="text-base font-medium text-fg" role="status">
                            <Show when={props.markers.length > 0} fallback={t('timeline.noEventsDay')}>
                                {t('timeline.events', { count: props.markers.length })}
                            </Show>
                        </p>
                    </div>

                    <div
                        role="group"
                        aria-label={t('timeline.track', { camera: props.camera, day: props.day })}
                        class="cursor-pointer"
                        onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();

                            if (rect.width <= 0) {
                                return;
                            }

                            const fraction = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);

                            scrollToHour(range().start + fraction * (range().end - range().start));
                        }}
                    >
                        <CoverageBar
                            window={range()}
                            spans={props.coverage.spans}
                            gaps={props.coverage.unavailable}
                            markers={props.markers}
                            height={36}
                        />
                        <div class="mt-1 flex justify-between text-xs text-fg-muted" aria-hidden="true">
                            <span>00</span>
                            <span>06</span>
                            <span>12</span>
                            <span>18</span>
                            <span>24</span>
                        </div>
                    </div>
                    <p class="text-sm text-fg-subtle">{t('timeline.overview')}</p>
                </div>

                <ol class="space-y-3">
                    <For each={rows()}>
                        {(row) =>
                            row.kind === 'gap' ? (
                                <li class="flex items-center gap-3 px-1 py-1 text-sm text-fg-subtle">
                                    <Icon name="moon" class="size-5 shrink-0" />
                                    {t('timeline.gapRow', {
                                        from: formatHour(row.from),
                                        to: formatHour(row.to),
                                    })}
                                </li>
                            ) : (
                                <li
                                    class="scroll-mt-20 rounded-panel border border-line bg-surface p-3"
                                    data-hour-row={row.hour}
                                >
                                    <div class="mb-2 flex items-center gap-3">
                                        <h2 class="w-14 shrink-0 text-xl font-semibold tabular-nums text-fg">
                                            {formatHour(row.hour)}
                                        </h2>
                                        <div class="min-w-0 flex-1" data-hour={row.hour}>
                                            <CoverageBar
                                                window={{ start: row.hour, end: row.hour + HOUR_SECONDS }}
                                                spans={props.coverage.spans}
                                                gaps={props.coverage.unavailable}
                                                markers={row.markers}
                                                height={12}
                                            />
                                        </div>
                                    </div>

                                    <Show
                                        when={row.markers.length > 0}
                                        fallback={
                                            <p class="pl-[4.25rem] text-sm text-fg-subtle">
                                                {t('timeline.quietHour')}
                                            </p>
                                        }
                                    >
                                        <ul
                                            class="grid gap-2 sm:grid-cols-2"
                                            aria-label={t('timeline.eventsInHour', { hour: formatHour(row.hour) })}
                                        >
                                            <For each={row.markers}>
                                                {(marker) => {
                                                    const duration = () => markerDuration(marker);
                                                    const chosen = () => marker.id === props.selectedEvent;

                                                    return (
                                                        <li>
                                                            <a
                                                                href={eventUrl(marker.id, marker.start_time)}
                                                                class="flex min-h-14 items-center gap-3 rounded-control border bg-surface-raised px-3 transition-colors hover:bg-surface-overlay focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                                                classList={{
                                                                    'border-accent': chosen(),
                                                                    'border-line': !chosen(),
                                                                }}
                                                                title={markerTooltip(marker)}
                                                                aria-label={markerTooltip(marker)}
                                                                data-marker={marker.id}
                                                            >
                                                                <span
                                                                    class="grid size-10 shrink-0 place-items-center rounded-full"
                                                                    style={{
                                                                        color: labelColor(marker.label),
                                                                        'background-color': `color-mix(in srgb, ${labelColor(marker.label)} 18%, transparent)`,
                                                                    }}
                                                                >
                                                                    <LabelIcon label={marker.label} class="size-6" />
                                                                </span>
                                                                <span class="min-w-0 flex-1">
                                                                    <span class="block truncate text-base font-medium text-fg">
                                                                        {labelName(marker.label)}
                                                                    </span>
                                                                    <span class="block truncate text-sm text-fg-muted tabular-nums">
                                                                        {formatClock(marker.start_time)}
                                                                        {' · '}
                                                                        {duration() === null
                                                                            ? t('time.inProgress')
                                                                            : formatDuration(duration() as number)}
                                                                    </span>
                                                                </span>
                                                                <Icon
                                                                    name="chevronRight"
                                                                    class="size-5 shrink-0 text-fg-subtle"
                                                                />
                                                            </a>
                                                        </li>
                                                    );
                                                }}
                                            </For>
                                        </ul>
                                    </Show>
                                </li>
                            )
                        }
                    </For>
                </ol>

                <p class="sr-only">{cameraName(props.camera)}</p>
            </Show>

            <Show when={!hasRecordings()}>
                <Show when={props.error}>
                    {(detail) => (
                        <EmptyState
                            title={t('timeline.emptyError.title')}
                            description={t('timeline.emptyError.description', {
                                day: props.day,
                                detail: detail(),
                            })}
                            action={
                                <Show when={newestDay()}>
                                    {(day) => (
                                        <Button variant="secondary" onClick={() => go(props.camera, day())}>
                                            {t('timeline.goToDay', { day: day() })}
                                        </Button>
                                    )}
                                </Show>
                            }
                        />
                    )}
                </Show>

                <Show when={!props.error}>
                    <EmptyState
                        title={t('timeline.empty.title')}
                        description={t('timeline.empty.description', {
                            camera: props.camera,
                            day: props.day,
                        })}
                        action={
                            <Show when={newestDay()}>
                                {(day) => (
                                    <Button variant="secondary" onClick={() => go(props.camera, day())}>
                                        {t('timeline.goToDay', { day: day() })}
                                    </Button>
                                )}
                            </Show>
                        }
                    />
                </Show>
            </Show>
        </section>
    );
}
