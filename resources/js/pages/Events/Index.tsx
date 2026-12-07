import { For, Show } from 'solid-js';

import SpikeHlsPlayer from '../../components/SpikeHlsPlayer';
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
                    <span class="rounded-full border border-amber-400/40 bg-amber-400/10 px-3 py-1 text-xs font-semibold tracking-wide text-amber-200 uppercase">
                        SPIKE — temporary
                    </span>
                    <p class="text-sm text-slate-400">
                        Direct <code class="text-slate-300">reqwest</code> call to{' '}
                        <code class="text-slate-300">/api/events?limit={props.eventLimit}</code>. Replaced by
                        PBI 005/011/015.
                    </p>
                </div>

                <Show
                    when={!props.error}
                    fallback={
                        <div class="rounded-xl border border-red-400/40 bg-red-500/10 p-5">
                            <h2 class="text-base font-semibold text-red-200">Frigate unreachable</h2>
                            <p class="mt-1 text-sm text-red-100/80">{props.error}</p>
                            <p class="mt-3 text-xs text-red-100/60">
                                The page degrades to zero events. Set <code>FRIGATE_URL</code> in{' '}
                                <code>.env</code> and reload.
                            </p>
                        </div>
                    }
                >
                    <div class="flex flex-wrap items-baseline gap-3">
                        <h1 class="text-2xl font-semibold text-white">
                            {props.events.length} real event{props.events.length === 1 ? '' : 's'}
                        </h1>
                        <p class="text-sm text-slate-400">
                            from <code class="text-slate-300">{props.frigateBaseUrl}</code>
                        </p>
                    </div>

                    <Show
                        when={props.videoSrc}
                        fallback={
                            <p class="rounded-xl border border-white/10 bg-white/5 p-5 text-sm text-slate-300">
                                No event with a clip is available, so the spike player has no manifest to load.
                            </p>
                        }
                    >
                        {(src) => (
                            <section class="rounded-xl border border-white/10 bg-slate-900/60 p-4">
                                <h2 class="mb-3 text-sm font-semibold text-slate-200">
                                    HLS player — first event
                                </h2>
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
                                <p class="mt-3 text-xs text-slate-400">
                                    Canonical proxied path:{' '}
                                    <code class="text-slate-300">
                                        /frigate/vod/event/{props.events[0]?.id}/master.m3u8
                                    </code>
                                </p>
                            </section>
                        )}
                    </Show>

                    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        <For each={props.events}>
                            {(event) => (
                                <article class="overflow-hidden rounded-xl border border-white/10 bg-slate-900/60">
                                    <img
                                        class="aspect-video w-full bg-slate-800 object-cover"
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
                                            <h3 class="font-medium text-white">
                                                {event.label}
                                                <Show when={event.sub_label}>
                                                    {(subLabel) => (
                                                        <span class="text-slate-400"> / {subLabel()}</span>
                                                    )}
                                                </Show>
                                            </h3>
                                            <span class="rounded bg-white/10 px-2 py-0.5 text-xs text-slate-300">
                                                {event.has_clip ? 'clip' : 'snapshot'}
                                            </span>
                                        </div>
                                        <p class="text-xs text-slate-400">
                                            {event.camera} · {formatTime(event.start_time)}
                                        </p>
                                        <p class="text-xs text-slate-500">
                                            {formatDuration(event.start_time, event.end_time)}
                                            <Show when={event.top_score !== null}>
                                                {' '}
                                                · score {event.top_score?.toFixed(2)}
                                            </Show>
                                        </p>
                                        <p class="truncate text-[11px] text-slate-600">{event.id}</p>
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
