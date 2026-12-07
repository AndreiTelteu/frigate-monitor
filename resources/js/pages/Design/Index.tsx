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
import { t, type MessageKey } from '../../i18n';

const VARIANTS: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger'];
const BADGE_TONES: BadgeTone[] = ['neutral', 'accent', 'success', 'warning', 'danger', 'info'];
const TOAST_TONES: ToastTone[] = ['info', 'success', 'danger'];

const SURFACES: Array<[string, string, MessageKey]> = [
    ['canvas', 'bg-canvas', 'design.surface.canvas'],
    ['surface', 'bg-surface', 'design.surface.surface'],
    ['surface-raised', 'bg-surface-raised', 'design.surface.raised'],
    ['surface-overlay', 'bg-surface-overlay', 'design.surface.overlay'],
    ['line', 'bg-line', 'design.surface.line'],
    ['line-strong', 'bg-line-strong', 'design.surface.lineStrong'],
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
                        title={t('design.playerUnavailable')}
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
                                {t('design.playerManifest', {
                                    path: '/api/events/.../playback',
                                    url: data().hlsUrl,
                                    stream: data().stream,
                                    source: data().source,
                                })}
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
                        <h1 class="text-2xl font-semibold tracking-tight text-fg">{t('design.title')}</h1>
                        <Badge tone="accent">{t('design.devOnly')}</Badge>
                    </div>
                    <p class="max-w-2xl text-sm leading-6 text-fg-muted">
                        {t('design.intro')}
                    </p>
                </header>

                <Section title={t('design.surfaces')} hint={t('design.surfacesHint')}>
                    <div class="grid gap-2 sm:grid-cols-3">
                        <For each={SURFACES}>
                            {([name, swatch, use]) => (
                                <div class="rounded-panel border border-line bg-surface p-3">
                                    <div class={`h-10 w-full rounded-control border border-line ${swatch}`} />
                                    <p class="mt-2 font-mono text-xs text-fg">{name}</p>
                                    <p class="text-2xs text-fg-subtle">{t(use)}</p>
                                </div>
                            )}
                        </For>
                    </div>
                </Section>

                <Section title={t('design.status')}>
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

                <Section title={t('design.labels')} hint={t('design.labelsHint')}>
                    <div class="flex flex-wrap gap-2">
                        <For each={KNOWN_LABELS}>{(label) => <LabelBadge label={label} />}</For>
                        <LabelBadge label="skateboard" />
                    </div>
                </Section>

                <Section title={t('design.button')}>
                    <div class="flex flex-wrap items-center gap-2">
                        <For each={VARIANTS}>
                            {(variant) => <Button variant={variant}>{variant}</Button>}
                        </For>
                        <Button variant="secondary" size="sm">
                            {t('design.small')}
                        </Button>
                        <Button disabled>{t('design.disabled')}</Button>
                        <Button variant="secondary">
                            <span aria-hidden="true">＋</span> {t('design.withIcon')}
                        </Button>
                    </div>
                </Section>

                <Section title={t('design.inputs')} hint={t('design.inputsHint')}>
                    <div class="grid gap-4 sm:grid-cols-2">
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">{t('design.search')}</span>
                            <Input type="search" placeholder={t('design.searchHint')} />
                        </label>
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">{t('design.camera')}</span>
                            <Select value="driveway">
                                <option value="driveway">driveway</option>
                                <option value="garden">garden</option>
                                <option value="gate">gate</option>
                            </Select>
                        </label>
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">{t('design.invalid')}</span>
                            <Input invalid value="not-a-date" aria-describedby="design-invalid-hint" />
                            <span id="design-invalid-hint" class="text-2xs text-danger">
                                {t('design.invalidHint')}
                            </span>
                        </label>
                        <label class="space-y-1.5">
                            <span class="text-xs font-medium text-fg-muted">{t('design.disabledField')}</span>
                            <Input disabled value={t('design.readOnly')} />
                        </label>
                    </div>
                </Section>

                <Section title={t('design.badge')}>
                    <div class="flex flex-wrap gap-2">
                        <For each={BADGE_TONES}>{(tone) => <Badge tone={tone}>{tone}</Badge>}</For>
                    </div>
                </Section>

                <Section title={t('design.skeleton')}>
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
                                            {t('design.toast', { tone })}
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
                                                ? t('design.toastDanger')
                                                : t('design.toastInfo')}
                                        </Toast>
                                    )}
                                </For>
                                <Show when={toasts().length === 0}>
                                    <p class="text-xs text-fg-subtle">{t('design.noToasts')}</p>
                                </Show>
                            </div>
                        </div>
                    </div>
                </Section>

                <Section title={t('design.player')} hint={t('design.playerHint')}>
                    <PlayerPreview />
                </Section>

                <Section title={t('design.states')}>
                    <div class="grid gap-4 lg:grid-cols-2">
                        <EmptyState
                            title={t('design.empty.title')}
                            description={t('design.empty.description')}
                            action={<Button size="sm">{t('design.empty.action')}</Button>}
                        />
                        <ErrorState
                            title={t('design.error.title')}
                            message={t('design.error.message')}
                            details="GET /frigate/api/events -> connect ECONNREFUSED"
                            onRetry={() => undefined}
                        />
                    </div>
                </Section>

                <Section title={t('design.dialog')} hint={t('design.dialogHint')}>
                    <Button onClick={() => setDialogOpen(true)}>{t('design.openDialog')}</Button>
                    <Dialog
                        open={dialogOpen()}
                        onClose={() => setDialogOpen(false)}
                        title={t('design.dialogTitle')}
                        description={t('design.dialogDescription')}
                        footer={
                            <>
                                <Button variant="ghost" size="sm" onClick={() => setDialogOpen(false)}>
                                    {t('common.cancel')}
                                </Button>
                                <Button size="sm" onClick={() => setDialogOpen(false)}>
                                    {t('design.download')}
                                </Button>
                            </>
                        }
                    >
                        <p>{t('design.dialogBody')}</p>
                    </Dialog>
                </Section>

                <footer class="border-t border-line pt-4 text-xs text-fg-subtle">
                    {t('design.footer')}
                </footer>
            </div>
        </AppLayout>
    );
}
