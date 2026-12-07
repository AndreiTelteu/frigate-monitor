import { For, Show } from 'solid-js';

import SpikeHlsPlayer from '../../components/SpikeHlsPlayer';
import Badge from '../../components/ui/Badge';
import EmptyState from '../../components/ui/EmptyState';
import ErrorState from '../../components/ui/ErrorState';
import AppLayout from '../../layouts/AppLayout';

type FrigateEvent = {
    id: string;
    camera: string;
    label: string;
    sub_label: string | null;
    start_time: number;
    end_time: number | null;
    top_score: number | null;
    has_clip: boolean;
    has_snapshot: boolean;
};

type Props = {
    events: FrigateEvent[];
    error: string | null;
    frigateBaseUrl: string;
    videoSrc: string | null;
    eventLimit: number;
};

const formatTime = (epoch: number) =>
    new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(
        new Date(epoch * 1000),
    );

const formatDuration = (start: number, end: number | null) =>
    end === null ? 'in progress' : `${Math.max(1, Math.round(end - start))} s`;

// SPIKE (PBI 001): temporary page, replaced by PBI 005 (typed client),
// PBI 011 (review player) and PBI 015 (event details).
export default function Index(props: Props) {
    return (
        <AppLayout>
            <section class="space-y-6">
                <div class="flex flex-wrap items-center gap-3">
                    <Badge tone="warning">SPIKE — temporary</Badge>
                    <p class="text-sm text-fg-muted">
                        Direct <code class="text-fg">reqwest</code> call to{' '}
                        <code class="text-fg">/api/events?limit={props.eventLimit}</code>. Replaced by
                        PBI 005/011/015.
                    </p>
                </div>

                <Show
                    when={!props.error}
                    fallback={
                        <ErrorState
                            title="Frigate unreachable"
                            message={props.error ?? undefined}
                            details={`GET ${props.frigateBaseUrl}/api/events?limit=${props.eventLimit}`}
                        >
                            <p class="mt-2 text-xs text-fg-subtle">
                                The page degrades to zero events. Set <code class="text-fg-muted">FRIGATE_URL</code>{' '}
                                in <code class="text-fg-muted">.env</code> and reload.
                            </p>
                        </ErrorState>
                    }
                >
                    <div class="flex flex-wrap items-baseline gap-3">
                        <h1 class="text-2xl font-semibold tracking-tight text-fg">
                            {props.events.length} real event{props.events.length === 1 ? '' : 's'}
                        </h1>
                        <p class="text-sm text-fg-muted">
                            from <code class="text-fg">{props.frigateBaseUrl}</code>
                        </p>
                    </div>

                    <Show
                        when={props.videoSrc}
                        fallback={
                            <EmptyState
                                title="No clip to play"
                                description="No event with a clip is available, so the spike player has no manifest to load."
                            />
                        }
                    >
                        {(src) => (
                            <section class="rounded-panel border border-line bg-surface/60 p-4">
                                <h2 class="mb-3 text-sm font-semibold text-fg">HLS player — first event</h2>
                                {/* SPIKE: direct Frigate URL for the no-nginx run; production uses the same
                                    path through nginx: /frigate/vod/event/{id}/master.m3u8. */}
                                <SpikeHlsPlayer
                                    src={src()}
                                    poster={
                                        props.events[0]
                                            ? `${props.frigateBaseUrl}/api/events/${props.events[0].id}/snapshot.jpg`
                                            : undefined
                                    }
                                />
                                <p class="mt-3 text-xs text-fg-subtle">
                                    Canonical proxied path:{' '}
                                    <code class="text-fg-muted">
                                        /frigate/vod/event/{props.events[0]?.id}/master.m3u8
                                    </code>
                                </p>
                            </section>
                        )}
                    </Show>

                    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        <For each={props.events}>
                            {(event) => (
                                <article class="overflow-hidden rounded-panel border border-line bg-surface">
                                    <img
                                        class="aspect-video w-full bg-surface-raised object-cover"
                                        src={`${props.frigateBaseUrl}/api/events/${event.id}/thumbnail.webp`}
                                        alt={`${event.camera} ${event.label}`}
                                        loading="lazy"
                                        decoding="async"
                                        onError={(error) => {
                                            error.currentTarget.style.visibility = 'hidden';
                                        }}
                                    />
                                    <div class="space-y-1 p-4">
                                        <div class="flex items-center justify-between gap-2">
                                            <h3 class="font-medium text-fg">
                                                {event.label}
                                                <Show when={event.sub_label}>
                                                    {(subLabel) => (
                                                        <span class="text-fg-muted"> / {subLabel()}</span>
                                                    )}
                                                </Show>
                                            </h3>
                                            <Badge>{event.has_clip ? 'clip' : 'snapshot'}</Badge>
                                        </div>
                                        <p class="text-xs text-fg-muted">
                                            {event.camera} · {formatTime(event.start_time)}
                                        </p>
                                        <p class="text-xs text-fg-subtle">
                                            {formatDuration(event.start_time, event.end_time)}
                                            <Show when={event.top_score !== null}>
                                                {' '}
                                                · score {event.top_score?.toFixed(2)}
                                            </Show>
                                        </p>
                                        <p class="truncate font-mono text-[11px] text-fg-subtle">{event.id}</p>
                                    </div>
                                </article>
                            )}
                        </For>
                    </div>
                </Show>
            </section>
        </AppLayout>
    );
}
