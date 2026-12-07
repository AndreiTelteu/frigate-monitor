import { For, Show, createResource, createSignal, type JSX } from 'solid-js';

import HlsPlayer from '../../components/player/HlsPlayer';
import Badge, { type BadgeTone } from '../../components/ui/Badge';
import Button, { type ButtonVariant } from '../../components/ui/Button';
import Dialog from '../../components/ui/Dialog';
import EmptyState from '../../components/ui/EmptyState';
import ErrorState from '../../components/ui/ErrorState';
import Input from '../../components/ui/Input';
import LabelBadge from '../../components/ui/LabelBadge';
import Select from '../../components/ui/Select';
import Skeleton from '../../components/ui/Skeleton';
import Toast, { type ToastTone } from '../../components/ui/Toast';
import AppLayout from '../../layouts/AppLayout';
import { KNOWN_LABELS } from '../../lib/labels';
import { manifestTime, type TimelineClip } from '../../lib/vod';

const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger'];
const BADGE_TONES: BadgeTone[] = ['neutral', 'accent', 'success', 'warning', 'danger', 'info'];
const TOAST_TONES: ToastTone[] = ['info', 'success', 'danger'];

const SURFACES = [
    ['canvas', 'bg-canvas', 'page background'],
    ['surface', 'bg-surface', 'panels'],
    ['surface-raised', 'bg-surface-raised', 'controls, cards'],
    ['surface-overlay', 'bg-surface-overlay', 'popovers, toasts'],
    ['line', 'bg-line', 'hairlines'],
    ['line-strong', 'bg-line-strong', 'hover borders'],
];

const STATUS = [
    ['accent', 'bg-accent'],
    ['danger', 'bg-danger'],
    ['warning', 'bg-warning'],
    ['success', 'bg-success'],
    ['info', 'bg-info'],
];

function Section(props: { title: string; hint?: string; children: JSX.Element }) {
    return (
        <section class="space-y-3 border-t border-line pt-6">
            <div class="flex flex-wrap items-baseline gap-2">
                <h2 class="text-sm font-semibold tracking-tight text-fg">{props.title}</h2>
                <Show when={props.hint}>
                    <p class="text-xs text-fg-subtle">{props.hint}</p>
                </Show>
            </div>
            {props.children}
        </section>
    );
}

type ToastItem = { id: number; tone: ToastTone };

type Playback = {
    hlsUrl: string;
    posterUrl: string;
    range: { start: number; end: number };
    timelines: Record<string, TimelineClip[]>;
    stream: string;
    source: string;
};

/** A real event on the dev NVR; the gallery needs one known id to ask the server about. */
const SAMPLE_EVENT_ID = '1796379544.703305-lsyqwz';

/**
 * The player is only verifiable against a real manifest. The URL comes from the app's own
 * `/api/events/:id/playback`, so this page exercises the server-built `/frigate/vod/...` path and
 * the nginx proxy exactly like the review pages will.
 */
function PlayerPreview() {
    const [playback] = createResource(async () => {
        const response = await fetch(`/api/events/${SAMPLE_EVENT_ID}/playback`, {
            headers: { accept: 'application/json' },
        });

        if (!response.ok) {
            throw new Error(`answered ${response.status}`);
        }

        return (await response.json()) as Playback;
    });

    return (
        <div class="space-y-3">
            <Show when={playback.error}>
                {(error) => (
                    <ErrorState
                        title="Sample playback unavailable"
                        message={error().message}
                        details={`GET /api/events/${SAMPLE_EVENT_ID}/playback`}
                    />
                )}
            </Show>
            <Show when={playback.loading}>
                <Skeleton class="aspect-video" />
            </Show>
            <Show when={playback()}>
                {(data) => {
                    // `hlsUrl` points at the stream the server picked, so its clip list is the one
                    // that describes the manifest (`auto` is the derived 0.18.4 timeline).
                    const clips = data().timelines[data().stream] ?? data().timelines.auto ?? [];

                    return (
                        <>
                            <HlsPlayer
                                src={data().hlsUrl}
                                startAt={manifestTime(data().range.start, clips) / 1000}
                                poster={data().posterUrl}
                            />
                            <p class="text-xs leading-5 text-fg-subtle">
                                Manifest from{' '}
                                <code class="text-fg-muted">/api/events/.../playback</code>:{' '}
                                <code class="text-fg-muted">{data().hlsUrl}</code> — stream{' '}
                                <code class="text-fg-muted">{data().stream}</code>, source{' '}
                                <code class="text-fg-muted">{data().source}</code>. The server builds
                                the URL; the player never composes a Frigate path. Press play to
                                stream the recording through <code class="text-fg-muted">/frigate/</code>.
                            </p>
                        </>
                    );
                }}
            </Show>
        </div>
    );
}

// Dev-only primitive gallery. The server-side gate in src/routes/web.rs answers 404
// when APP_ENV is production, so this page is never rendered in a production build.
export default function Index() {
    const [dialogOpen, setDialogOpen] = createSignal(false);
    const [toasts, setToasts] = createSignal<ToastItem[]>([]);
    let nextToastId = 0;

    const pushToast = (tone: ToastTone) => {
        const id = ++nextToastId;
        setToasts((current) => [...current, { id, tone }]);
    };

    return (
        <AppLayout>
            <div class="space-y-8">
                <header class="space-y-2">
                    <div class="flex flex-wrap items-center gap-2">
                        <h1 class="text-2xl font-semibold tracking-tight text-fg">Design reference</h1>
                        <Badge tone="accent">dev only</Badge>
                    </div>
                    <p class="max-w-2xl text-sm leading-6 text-fg-muted">
                        Every primitive in one place so layout, contrast and focus states can be eyeballed.
                        Tokens come from <code class="text-fg">resources/css/app.css</code>; label colours come
                        from <code class="text-fg">resources/js/lib/labels.ts</code>.
                    </p>
                </header>

                <Section title="Surfaces" hint="dark is the only theme">
                    <div class="grid gap-2 sm:grid-cols-3">
                        <For each={SURFACES}>
                            {([name, swatch, use]) => (
                                <div class="rounded-panel border border-line bg-surface p-3">
                                    <div class={`h-10 w-full rounded-control border border-line ${swatch}`} />
                                    <p class="mt-2 font-mono text-xs text-fg">{name}</p>
                                    <p class="text-2xs text-fg-subtle">{use}</p>
                                </div>
                            )}
                        </For>
                    </div>
                </Section>

                <Section title="Status colours">
                    <div class="flex flex-wrap gap-2">
                        <For each={STATUS}>
                            {([name, swatch]) => (
                                <div class="flex items-center gap-2 rounded-pill border border-line bg-surface px-3 py-1.5">
                                    <span class={`size-2.5 rounded-pill ${swatch}`} />
                                    <span class="font-mono text-xs text-fg-muted">{name}</span>
                                </div>
                            )}
                        </For>
                    </div>
                </Section>

                <Section title="Object labels" hint="one mapping, consumed by timeline and grid later">
                    <div class="flex flex-wrap gap-2">
                        <For each={KNOWN_LABELS}>{(label) => <LabelBadge label={label} />}</For>
                        <LabelBadge label="skateboard" />
                    </div>
                </Section>

                <Section title="Button">
                    <div class="flex flex-wrap items-center gap-2">
                        <For each={VARIANTS}>
                            {(variant) => <Button variant={variant}>{variant}</Button>}
                        </For>
                        <Button variant="secondary" size="sm">
                            small
                        </Button>
                        <Button disabled>disabled</Button>
                        <Button variant="secondary">
                            <span aria-hidden="true">＋</span> with icon
                        </Button>
                    </div>
                </Section>

                <Section title="Input and Select" hint="focus-visible ring, aria-invalid styling">
                    <div class="grid gap-4 sm:grid-cols-2">
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">Search</span>
                            <Input type="search" placeholder="Search labels, cameras, notes…" />
                        </label>
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">Camera</span>
                            <Select value="driveway">
                                <option value="driveway">driveway</option>
                                <option value="garden">garden</option>
                                <option value="gate">gate</option>
                            </Select>
                        </label>
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">Invalid</span>
                            <Input invalid value="not-a-date" aria-describedby="design-invalid-hint" />
                            <span id="design-invalid-hint" class="text-2xs text-danger">
                                Use an ISO date, e.g. 2026-12-07.
                            </span>
                        </label>
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">Disabled</span>
                            <Input disabled value="read only" />
                        </label>
                    </div>
                </Section>

                <Section title="Badge">
                    <div class="flex flex-wrap gap-2">
                        <For each={BADGE_TONES}>{(tone) => <Badge tone={tone}>{tone}</Badge>}</For>
                    </div>
                </Section>

                <Section title="Skeleton and toasts">
                    <div class="grid gap-4 lg:grid-cols-2">
                        <div class="space-y-2 rounded-panel border border-line bg-surface p-4">
                            <Skeleton class="aspect-video" />
                            <Skeleton shape="text" class="w-2/3" />
                            <Skeleton shape="text" class="w-1/3" />
                            <div class="flex gap-2 pt-1">
                                <Skeleton shape="circle" />
                                <Skeleton shape="circle" />
                            </div>
                        </div>
                        <div class="space-y-2">
                            <div class="flex flex-wrap gap-2">
                                <For each={TOAST_TONES}>
                                    {(tone) => (
                                        <Button variant="secondary" size="sm" onClick={() => pushToast(tone)}>
                                            {tone} toast
                                        </Button>
                                    )}
                                </For>
                            </div>
                            <div class="space-y-2">
                                <For each={toasts()}>
                                    {(toast) => (
                                        <Toast
                                            tone={toast.tone}
                                            onDismiss={() =>
                                                setToasts((current) =>
                                                    current.filter((item) => item.id !== toast.id),
                                                )
                                            }
                                        >
                                            {toast.tone === 'danger'
                                                ? 'Frigate did not answer in 2 s.'
                                                : 'Filters saved for this camera.'}
                                        </Toast>
                                    )}
                                </For>
                                <Show when={toasts().length === 0}>
                                    <p class="text-xs text-fg-subtle">No toasts. Use the buttons above.</p>
                                </Show>
                            </div>
                        </div>
                    </div>
                </Section>

                <Section
                    title="Player"
                    hint="real manifest from /api/events/:id/playback, played through /frigate/"
                >
                    <PlayerPreview />
                </Section>

                <Section title="Empty and error states">
                    <div class="grid gap-4 lg:grid-cols-2">
                        <EmptyState
                            title="No events in this range"
                            description="Widen the time range or clear the label filter to see more."
                            action={<Button size="sm">Clear filters</Button>}
                        />
                        <ErrorState
                            title="Frigate unreachable"
                            message="The review UI could not reach the Frigate API through the proxy."
                            details="GET /frigate/api/events -> connect ECONNREFUSED"
                            onRetry={() => undefined}
                        />
                    </div>
                </Section>

                <Section title="Dialog" hint="native <dialog>, caller owns the open signal">
                    <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
                    <Dialog
                        open={dialogOpen()}
                        onClose={() => setDialogOpen(false)}
                        title="Download clip"
                        description="The clip is proxied through this app; nothing is fetched from Frigate directly."
                        footer={
                            <>
                                <Button variant="ghost" size="sm" onClick={() => setDialogOpen(false)}>
                                    Cancel
                                </Button>
                                <Button size="sm" onClick={() => setDialogOpen(false)}>
                                    Download
                                </Button>
                            </>
                        }
                    >
                        <p>
                            Event <code class="text-fg">1780000000.123456-abcdef</code> is 24 s long and
                            includes audio.
                        </p>
                    </Dialog>
                </Section>

                <footer class="border-t border-line pt-4 text-xs text-fg-subtle">
                    Focus any control with Tab to check the focus-visible ring. Enable “reduce motion” in the
                    OS to check that transitions and animations stop.
                </footer>
            </div>
        </AppLayout>
    );
}
