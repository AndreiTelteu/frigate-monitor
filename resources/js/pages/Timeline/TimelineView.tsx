import { router } from 'inertia-adapter-solid';
import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';

import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import Select from '../../components/ui/Select';
import { labelColor, labelDisplayName } from '../../lib/labels';
import { t } from '../../i18n';

import {
    eventUrl,
    formatClock,
    formatDay,
    formatDuration,
    formatHour,
    formatHourNumber,
    hourAt,
    hourHasRecording,
    hourStarts,
    latestDay,
    markerBox,
    markerDuration,
    markerTooltip,
    neighborDay,
    segmentBox,
    timelineUrl,
    timelineWindow,
    type Box,
    type Coverage,
    type Gap,
    type Marker,
    type Span,
    type Zoom,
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

const LABEL = 'text-2xs font-medium tracking-[0.14em] text-fg-muted uppercase';
const FIELD = 'space-y-1.5';

function boxStyle(box: Box): Record<string, string> {
    return { left: `${box.left}%`, width: `${box.width}%` };
}

export default function TimelineView(props: TimelinePageProps) {
    const [zoom, setZoom] = createSignal<Zoom>({ level: 'day' });
    const [hovered, setHovered] = createSignal<Marker | null>(null);

    let dayKey = `${props.camera}|${props.day}`;

    // A new day (or camera) is a new window; the hour zoom of the previous day is meaningless.
    createEffect(() => {
        const key = `${props.camera}|${props.day}`;

        if (key !== dayKey) {
            dayKey = key;
            setZoom({ level: 'day' });
        }
    });

    const range = () => props.coverage.range;
    const view = createMemo(() => timelineWindow(range(), zoom()));
    const spans = createMemo(() =>
        props.coverage.spans
            .map((span) => ({ span, box: segmentBox(span.start_time, span.end_time, view()) }))
            .filter((entry): entry is { span: Span; box: Box } => entry.box !== null),
    );
    const gaps = createMemo(() =>
        props.coverage.unavailable
            .map((gap) => ({ gap, box: segmentBox(gap.start_time, gap.end_time, view()) }))
            .filter((entry): entry is { gap: Gap; box: Box } => entry.box !== null),
    );
    const markers = createMemo(() =>
        props.markers
            .map((marker) => ({ marker, box: markerBox(marker, view()) }))
            .filter((entry): entry is { marker: Marker; box: Box } => entry.box !== null),
    );
    const hasRecordings = () => props.coverage.spans.length > 0;
    const hours = createMemo(() => hourStarts(range()));

    const selected = createMemo(
        () => props.markers.find((marker) => marker.id === props.selectedEvent) ?? null,
    );

    const ticks = createMemo(() => {
        const open = view();

        return [0, 0.25, 0.5, 0.75, 1].map((fraction) => ({
            fraction,
            epoch: open.start + fraction * (open.end - open.start),
        }));
    });

    const go = (camera: string, day: string) => {
        router.get(timelineUrl(camera, day), {}, { preserveState: true, preserveScroll: true });
    };

    const previousDay = createMemo(() => neighborDay(props.recordingsSummary, props.day, -1));
    const nextDay = createMemo(() => neighborDay(props.recordingsSummary, props.day, 1));
    const newestDay = createMemo(() => latestDay(props.recordingsSummary));

    const pickMarker = (marker: Marker) => {
        router.visit(eventUrl(marker.id, marker.start_time));
    };

    const zoomToHourAt = (clientX: number, element: HTMLElement) => {
        const rect = element.getBoundingClientRect();

        if (rect.width <= 0) {
            return;
        }

        const fraction = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
        const open = view();
        const epoch = open.start + fraction * (open.end - open.start);

        setZoom({ level: 'hour', start: hourAt(range(), epoch) });
    };

    return (
        <section class="space-y-4">
            <header class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 class="text-2xl font-semibold tracking-tight text-fg">{t('timeline.title')}</h1>
                <p class="text-sm text-fg-muted">
                    {props.cameras.find((option) => option.name === props.camera)?.friendlyName ??
                        props.camera}
                    {' · '}
                    {formatDay(range().start)}
                </p>
                <Badge tone={zoom().level === 'hour' ? 'accent' : 'neutral'}>
                    {zoom().level === 'hour' ? t('timeline.hourView') : t('timeline.dayView')}
                </Badge>
                <Show when={props.markers.length > 0}>
                    <span class="text-xs text-fg-muted">
                        {t('timeline.events', { count: props.markers.length })}
                    </span>
                </Show>
            </header>

            <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div class={FIELD}>
                    <label class={LABEL} for="timeline-camera">
                        {t('timeline.camera')}
                    </label>
                    <Select
                        id="timeline-camera"
                        value={props.camera}
                        onChange={(event) => go(event.currentTarget.value, props.day)}
                    >
                        <For each={props.cameras}>
                            {(camera) => (
                                <option value={camera.name}>
                                    {camera.friendlyName ?? camera.name}
                                </option>
                            )}
                        </For>
                    </Select>
                </div>

                <div class={`${FIELD} sm:col-span-1 lg:col-span-2`}>
                    <span class={LABEL} id="timeline-day-label">
                        {t('timeline.day')}
                    </span>
                    <div class="flex items-center gap-1.5" role="group" aria-labelledby="timeline-day-label">
                        <Button
                            variant="secondary"
                            size="sm"
                            aria-label={t('timeline.previousDay')}
                            disabled={previousDay() === null}
                            onClick={() => {
                                const day = previousDay();

                                if (day) {
                                    go(props.camera, day);
                                }
                            }}
                        >
                            ◀
                        </Button>
                        <Select
                            aria-label={t('timeline.dayWithRecordings')}
                            value={props.day}
                            onChange={(event) => go(props.camera, event.currentTarget.value)}
                        >
                            <Show when={!props.recordingsSummary.includes(props.day)}>
                                <option value={props.day} selected={true}>{props.day}</option>
                            </Show>
                            <For each={[...props.recordingsSummary].sort().reverse()}>
                                {(day) => <option value={day} selected={day === props.day}>{day}</option>}
                            </For>
                        </Select>
                        <Button
                            variant="secondary"
                            size="sm"
                            aria-label={t('timeline.nextDay')}
                            disabled={nextDay() === null}
                            onClick={() => {
                                const day = nextDay();

                                if (day) {
                                    go(props.camera, day);
                                }
                            }}
                        >
                            ▶
                        </Button>
                    </div>
                </div>

                <div class={FIELD}>
                    <span class={LABEL} id="timeline-zoom-label">
                        {t('timeline.zoom')}
                    </span>
                    <div class="flex gap-1.5" role="group" aria-labelledby="timeline-zoom-label">
                        <Button
                            size="sm"
                            variant={zoom().level === 'day' ? 'primary' : 'secondary'}
                            aria-pressed={zoom().level === 'day'}
                            onClick={() => setZoom({ level: 'day' })}
                        >
                            {t('timeline.day')}
                        </Button>
                        <Button
                            size="sm"
                            variant={zoom().level === 'hour' ? 'primary' : 'secondary'}
                            aria-pressed={zoom().level === 'hour'}
                            onClick={() =>
                                setZoom({
                                    level: 'hour',
                                    start: (() => {
                                        const current = zoom();

                                        return current.level === 'hour' ? current.start : range().start;
                                    })(),
                                })
                            }
                        >
                            {t('timeline.hour')}
                        </Button>
                    </div>
                </div>
            </div>

            <Show when={props.error}>
                {(detail) => (
                    <p
                        class="rounded-control border border-warning/40 bg-warning/8 px-3 py-2 text-xs text-fg-muted"
                        role="status"
                    >
                        {t('timeline.nvrError', { detail: detail() })}
                    </p>
                )}
            </Show>

            <Show when={hasRecordings()}>
                <div class="space-y-2">
                    <div class="relative h-5" aria-hidden="true">
                        <For each={ticks()}>
                            {(tick) => (
                                <span
                                    class="absolute top-0 text-2xs text-fg-muted"
                                    style={{
                                        left: `${tick.fraction * 100}%`,
                                        transform:
                                            tick.fraction === 0
                                                ? 'none'
                                                : tick.fraction === 1
                                                  ? 'translateX(-100%)'
                                                  : 'translateX(-50%)',
                                    }}
                                >
                                    {formatClock(tick.epoch)}
                                </span>
                            )}
                        </For>
                    </div>

                    <div
                        role="group"
                        aria-label={t('timeline.track', { camera: props.camera, day: props.day })}
                        class="relative h-32 cursor-zoom-in overflow-hidden rounded-panel border border-line bg-surface"
                        onClick={(event) =>
                            zoomToHourAt(event.clientX, event.currentTarget)
                        }
                    >
                        <For each={gaps()}>
                            {(entry) => (
                                <div
                                    class="absolute inset-y-0 border-x border-line-strong/60"
                                    data-gap={`${entry.gap.start_time}-${entry.gap.end_time}`}
                                    style={{
                                        ...boxStyle(entry.box),
                                        'background-image':
                                            'repeating-linear-gradient(45deg, var(--color-line-strong) 0 1px, transparent 1px 7px)',
                                    }}
                                />
                            )}
                        </For>

                        <For each={spans()}>
                            {(entry) => (
                                <div
                                    class="absolute inset-y-0 border-x border-success/40 bg-success/25"
                                    data-span={`${entry.span.start_time}-${entry.span.end_time}`}
                                    style={boxStyle(entry.box)}
                                />
                            )}
                        </For>

                        <For each={markers()}>
                            {(entry) => (
                                <button
                                    type="button"
                                    class="absolute top-2 bottom-2 min-w-[2px] rounded-[2px] border border-black/30 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                                    style={{
                                        ...boxStyle(entry.box),
                                        'background-color': labelColor(entry.marker.label),
                                        opacity: 0.85,
                                    }}
                                    aria-label={markerTooltip(entry.marker)}
                                    title={markerTooltip(entry.marker)}
                                    data-marker={entry.marker.id}
                                    onMouseEnter={() => setHovered(entry.marker)}
                                    onMouseLeave={() => setHovered(null)}
                                    onFocus={() => setHovered(entry.marker)}
                                    onBlur={() => setHovered(null)}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        pickMarker(entry.marker);
                                    }}
                                />
                            )}
                        </For>
                    </div>

                    <div class="grid auto-cols-fr grid-flow-col gap-px" role="group" aria-label={t('timeline.hours')}>
                        <For each={hours()}>
                            {(hour, index) => {
                                const active = () => {
                                    const current = zoom();

                                    return current.level === 'hour' && current.start === hour;
                                };

                                return (
                                    <button
                                        type="button"
                                        class="relative h-8 border-b-2 text-2xs text-fg-muted transition-colors hover:bg-white/5"
                                        classList={{
                                            'border-success bg-success/15 text-fg': hourHasRecording(
                                                props.coverage.spans,
                                                hour,
                                            ),
                                            'border-transparent': !hourHasRecording(
                                                props.coverage.spans,
                                                hour,
                                            ),
                                            'outline outline-1 outline-accent':
                                                active(),
                                        }}
                                        aria-label={t('timeline.showHour', { hour: formatHour(hour) })}
                                        aria-pressed={active()}
                                        title={formatHour(hour)}
                                        data-hour={hour}
                                        onClick={() => setZoom({ level: 'hour', start: hour })}
                                    >
                                        {index() % 3 === 0 ? formatHourNumber(hour) : ''}
                                    </button>
                                );
                            }}
                        </For>
                    </div>

                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-fg-muted">
                        <span class="flex items-center gap-1">
                            <span class="inline-block h-2 w-4 rounded-[1px] bg-success/40" />
                            {t('timeline.recorded')}
                        </span>
                        <span class="flex items-center gap-1">
                            <span
                                class="inline-block h-2 w-4 rounded-[1px] border border-line-strong/60"
                                style={{
                                    'background-image':
                                        'repeating-linear-gradient(45deg, var(--color-line-strong) 0 1px, transparent 1px 4px)',
                                }}
                            />
                            {t('timeline.noRecording')}
                        </span>
                        <span class="flex items-center gap-1">
                            <span class="inline-block h-2 w-4 rounded-[1px] bg-label-person" />
                            {t('timeline.markerLegend')}
                        </span>
                        <span class="ml-auto">
                            {t('timeline.trackHint')}
                        </span>
                    </div>

                    <p class="min-h-4 font-mono text-2xs text-fg-muted" role="status" aria-live="polite">
                        <Show when={hovered()} fallback={selected() ? markerTooltip(selected()!) : ''}>
                            {(marker) => markerTooltip(marker())}
                        </Show>
                    </p>
                </div>
            </Show>

            <Show when={selected()}>
                {(marker) => (
                    <div class="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-surface/60 p-3">
                        <Badge tone="neutral">{labelDisplayName(marker().label)}</Badge>
                        <span class="text-sm text-fg">{formatClock(marker().start_time)}</span>
                        <span class="text-xs text-fg-muted">
                            {markerDuration(marker()) === null
                                ? t('time.inProgress')
                                : formatDuration(markerDuration(marker()) as number)}
                        </span>
                        <a
                            class="ml-auto rounded-control border border-line-strong bg-surface-raised px-3 py-1.5 text-sm text-fg hover:bg-surface-overlay"
                            href={eventUrl(marker().id, marker().start_time)}
                        >
                            {t('timeline.openInPlayer')} <span aria-hidden="true">→</span>
                        </a>
                    </div>
                )}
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
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => go(props.camera, day())}
                                        >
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
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => go(props.camera, day())}
                                    >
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
