/**
 * One camera tile: a lazily started MSE stream, a snapshot fallback, per-tile error recovery and
 * the single audio lane.
 *
 * The tile owns its retry schedule and its main/sub choice; nothing here can throw an error into
 * a sibling tile. A paused tile (hidden tab) is detached, not muted: no socket, no snapshot tick.
 */

import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';

import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import { t } from '../../i18n';
import {
    HEVC_MIME,
    MAX_LIVE_STREAMS,
    cameraEventsUrl,
    codecWarning,
    fallbackFrameUrl,
    formatReadyMs,
    latestSnapshotUrl,
    retryDelay,
    shouldRetry,
    type LiveCamera,
    type LiveCameraStreams,
    type LiveCodecs,
    type LiveLatencyMode,
    type LiveStreamVariant,
} from '../../lib/live';

import type { LivePlayerFactory } from './player';
import { useGo2rtc } from './useGo2rtc';

export type LiveTileProps = {
    camera: LiveCamera;
    streams: LiveCameraStreams;
    /** Reported codecs keyed by go2rtc stream name. */
    codecs: Record<string, LiveCodecs>;
    latencyMode: LiveLatencyMode;
    /** Holds one of the four stream slots. */
    active: boolean;
    /** Visible, but waiting for a slot. */
    queued: boolean;
    /** The tab is hidden: every tile stops, and resumes from a clean slate when it returns. */
    paused: boolean;
    /** This tile is the single one allowed to play audio. */
    audio: boolean;
    onAudioChange: (enabled: boolean) => void;
    /** `ratio` is the fraction of the tile the viewport shows; the queue evicts the lowest. */
    onVisibleChange: (visible: boolean, ratio: number) => void;
    /** Test seam; the page leaves it unset. */
    createPlayer?: LivePlayerFactory;
};

/** A single camera tile in the Live grid. */
export default function LiveTile(props: LiveTileProps) {
    let tile: HTMLElement | undefined;
    let container: HTMLDivElement | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const [variant, setVariant] = createSignal<LiveStreamVariant>(props.streams.main ? 'main' : 'sub');
    const [failure, setFailure] = createSignal<string | null>(null);
    const [failures, setFailures] = createSignal(0);
    const [generation, setGeneration] = createSignal(0);
    const [frame, setFrame] = createSignal(0);
    const [fullscreen, setFullscreen] = createSignal(false);

    const name = () => props.camera.friendlyName || props.camera.name;

    const stopRetry = () => {
        clearTimeout(retryTimer);
        retryTimer = undefined;
    };

    onCleanup(stopRetry);

    const streamName = createMemo(() => {
        const chosen = variant() === 'sub' ? props.streams.sub : props.streams.main;

        return chosen ?? props.streams.main ?? props.streams.sub;
    });

    const streamCodecs = createMemo(() => {
        const stream = streamName();

        return stream ? props.codecs[stream] : undefined;
    });

    // MediaSource is the only decoder MSE can use; its absence is an unsupported H.265 too.
    const supportsHevc = () =>
        typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(HEVC_MIME);

    const codecBlock = createMemo(() => codecWarning(streamCodecs(), supportsHevc()));

    /** The tile holds a slot and the page is on screen; anything else means "no socket". */
    const running = () => props.active && !props.paused;

    const stream = createMemo(() => (running() && !codecBlock() ? (streamName() ?? null) : null));

    const shownFailure = createMemo(() => (props.paused || codecBlock() ? null : failure()));

    const { state, readyMs } = useGo2rtc({
        stream,
        container: () => container,
        audio: () => props.audio,
        generation,
        factory: props.createPlayer,
        onReady: () => {
            stopRetry();
            setFailure(null);
            setFailures(0);
        },
        onError: (message) => {
            setFailure(message);

            const count = failures() + 1;
            setFailures(count);

            if (!shouldRetry(count)) {
                return;
            }

            stopRetry();
            retryTimer = setTimeout(() => {
                // The failure stays on screen until a frame actually plays: a retry that shows a
                // black tile for eight seconds is worse than the snapshot it replaces.
                setGeneration((value) => value + 1);
            }, retryDelay(count - 1));
        },
    });

    // A tile that comes back into a slot — or a tab that becomes visible again — starts with a
    // clean retry budget; one that leaves stops its pending retries so a queued or hidden tile does
    // not reconnect behind the viewer's back.
    createEffect(
        on(running, (isRunning) => {
            if (isRunning) {
                setFailure(null);
                setFailures(0);

                return;
            }

            stopRetry();
        }),
    );

    // The 1 fps snapshot fallback: Frigate already serves it, so a failed MSE costs one small
    // image per second instead of a black rectangle. It only ticks for a running tile, so a hidden
    // tab or a queued tile stops asking Frigate for frames.
    const fallback = createMemo(() => running() && Boolean(failure() || codecBlock()));

    /**
     * The tile's state in words. It is part of the group's accessible name, so a screen reader that
     * lands on a tile hears "Curte camera, connecting" instead of only "Curte camera" — the same
     * connecting/live/error/queued a sighted reviewer reads off the overlays. Nothing here is a live
     * region: one per camera would talk over the page, and the page-level summary already announces
     * the streaming count.
     */
    const stateWord = createMemo(() => {
        if (props.paused) {
            return t('live.tile.paused');
        }

        if (codecBlock() === 'h265') {
            return t('live.tile.h265');
        }

        if (shownFailure()) {
            return t('live.tile.error');
        }

        if (props.queued) {
            return t('live.tile.queued');
        }

        if (!props.active) {
            return t('live.tile.notStarted');
        }

        return state() === 'playing' ? t('live.tile.live') : t('live.tile.connecting');
    });

    let frameTimer: ReturnType<typeof setTimeout> | undefined;

    const nextFrame = () => {
        clearTimeout(frameTimer);

        if (!fallback()) {
            return;
        }

        // One second *after* the previous frame rendered: a 450 KB full-size snapshot takes longer
        // than a second over the LAN, and replacing it mid-request only aborts it.
        frameTimer = setTimeout(() => setFrame((value) => value + 1), 1_000);
    };

    onCleanup(() => clearTimeout(frameTimer));

    createEffect(
        on(fallback, (shown) => {
            clearTimeout(frameTimer);

            if (shown) {
                setFrame((value) => value + 1);
            }
        }),
    );

    onMount(() => {
        if (!tile) {
            return;
        }

        if (typeof IntersectionObserver === 'undefined') {
            props.onVisibleChange(true, 1);

            return;
        }

        const observer = new IntersectionObserver(
            (entries) => {
                const entry = entries[entries.length - 1];

                if (entry) {
                    props.onVisibleChange(entry.isIntersecting, entry.intersectionRatio);
                }
            },
            // A small margin starts a tile just before it is fully on screen; 0.01 means "any
            // part of the tile is near the viewport", not "a fifth of it".
            { threshold: 0.01, rootMargin: '120px 0px' },
        );

        observer.observe(tile);
        onCleanup(() => observer.disconnect());
    });

    // The fullscreen button is the keyboard path for what a double click does with a mouse, so the
    // button has to follow a fullscreen the platform started or ended some other way (Escape).
    onMount(() => {
        const syncFullscreen = () => setFullscreen(document.fullscreenElement === tile);

        document.addEventListener('fullscreenchange', syncFullscreen);
        onCleanup(() => document.removeEventListener('fullscreenchange', syncFullscreen));
    });

    const chooseVariant = (value: string) => {
        stopRetry();
        setFailure(null);
        setFailures(0);
        setVariant(value === 'sub' ? 'sub' : 'main');
    };

    const retryNow = () => {
        stopRetry();
        setFailures(0);
        setGeneration((value) => value + 1);
    };

    const toggleFullscreen = () => {
        if (!tile) {
            return;
        }

        if (document.fullscreenElement === tile) {
            void document.exitFullscreen?.();

            return;
        }

        const request = tile.requestFullscreen?.();

        if (request) {
            void request.catch(() => undefined);
        }
    };

    return (
        <article
            ref={tile}
            data-camera={props.camera.name}
            role="group"
            aria-label={t('live.tile.cameraState', { camera: name(), state: stateWord() })}
            class="group relative aspect-video overflow-hidden rounded-panel border border-line bg-black"
            onDblClick={toggleFullscreen}
        >
            <div ref={container} class="absolute inset-0 [&_video]:h-full [&_video]:w-full" />

            <Show when={fallback()}>
                <img
                    src={fallbackFrameUrl(props.camera.name, frame())}
                    alt=""
                    aria-hidden="true"
                    class="absolute inset-0 h-full w-full object-contain"
                    onLoad={nextFrame}
                    onError={nextFrame}
                />
            </Show>

            <Show when={props.paused}>
                <div class="absolute inset-0 grid place-items-center bg-canvas/80 p-4 text-center">
                    <p class="text-xs text-fg-muted">
                        {t('live.tile.pausedDetail')}
                    </p>
                </div>
            </Show>

            <Show when={!props.paused && codecBlock() === 'h265'}>
                <div class="absolute inset-0 grid place-items-center bg-canvas/85 p-4 text-center">
                    <div class="max-w-xs space-y-1" role="status" aria-live="polite">
                        <Badge tone="warning">H.265</Badge>
                        <p class="text-sm font-medium text-fg">{t('live.tile.h265.title')}</p>
                        <p class="text-xs text-fg-muted">
                            {t('live.tile.h265.detail', {
                                codecs: streamCodecs()?.video.join(', ') || 'H.265',
                            })}
                        </p>
                    </div>
                </div>
            </Show>

            <Show when={shownFailure()}>
                {(message) => (
                    <div class="absolute inset-0 grid place-items-center bg-canvas/85 p-4 text-center">
                        <div class="max-w-xs space-y-1" role="status" aria-live="polite">
                            <Badge tone="danger">{t('live.tile.failure.title')}</Badge>
                            <p class="text-xs text-fg-muted">{message()}</p>
                            <p class="text-2xs text-fg-muted">
                                {shouldRetry(failures())
                                    ? t('live.tile.retrying', { count: failures() })
                                    : t('live.tile.retriesStopped')}
                            </p>
                            <Button size="sm" variant="secondary" onClick={retryNow}>
                                {t('live.tile.retryNow')}
                            </Button>
                        </div>
                    </div>
                )}
            </Show>

            <Show when={!props.paused && props.queued}>
                <div class="absolute inset-0 grid place-items-center bg-canvas/70 p-4 text-center">
                    <p class="text-xs text-fg-muted">
                        {t('live.tile.queuedDetail', { max: MAX_LIVE_STREAMS })}
                    </p>
                </div>
            </Show>

            <Show when={!props.paused && !props.active && !props.queued}>
                <div class="absolute inset-0 grid place-items-center bg-canvas/60 p-4 text-center">
                    <p class="text-xs text-fg-muted">{t('live.tile.scrollIntoView')}</p>
                </div>
            </Show>

            <Show when={running() && !failure() && !codecBlock() && state() === 'connecting'}>
                <div
                    class="pointer-events-none absolute inset-0 grid place-items-center"
                    role="status"
                    aria-live="polite"
                >
                    <span
                        class="size-8 animate-spin rounded-full border-2 border-line-strong border-t-accent"
                        aria-hidden="true"
                    />
                    <span class="sr-only">{t('live.tile.connectingTo', { camera: name() })}</span>
                </div>
            </Show>

            <header class="on-media pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-3 py-2">
                <span class="truncate text-sm font-medium text-white">{name()}</span>

                <Show when={readyMs()}>
                    {(elapsed) => (
                        <Badge tone="success" title={t('live.tile.readyInTitle')}>
                            <span class="sr-only">{t('live.tile.readyIn')} </span>
                            {formatReadyMs(elapsed())}
                        </Badge>
                    )}
                </Show>

                <Show when={!readyMs()}>
                    <Badge tone="neutral" title={t('live.tile.latencyTitle')}>
                        <span class="sr-only">{t('live.tile.latency')} </span>
                        {props.latencyMode.toUpperCase()}
                    </Badge>
                </Show>

                <Show when={streamCodecs()?.video.length}>
                    <Badge tone="neutral">
                        <span class="sr-only">{t('live.tile.codec')} </span>
                        {streamCodecs()?.video.join(' / ').toUpperCase()}
                    </Badge>
                </Show>
            </header>

            <footer class="on-media absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/80 to-transparent px-2 py-2">
                <Button
                    size="sm"
                    variant="ghost"
                    class="text-white"
                    aria-label={props.audio ? t('live.tile.mute', { camera: name() }) : t('live.tile.unmute', { camera: name() })}
                    onClick={() => props.onAudioChange(!props.audio)}
                >
                    <span aria-hidden="true">{props.audio ? '🔊' : '🔇'}</span>
                </Button>

                <Show when={props.streams.sub && props.streams.main}>
                    <div class="w-24">
                        <Select
                            class="h-7 py-0 pr-7 text-2xs"
                            aria-label={t('live.tile.streamFor', { camera: name() })}
                            value={variant()}
                            onChange={(event) => chooseVariant(event.currentTarget.value)}
                        >
                            <option value="main">{t('live.tile.main')}</option>
                            <option value="sub">{t('live.tile.sub')}</option>
                        </Select>
                    </div>
                </Show>

                <div class="ml-auto flex items-center gap-1">
                    <Button
                        size="sm"
                        variant="ghost"
                        class="text-white"
                        aria-label={
                            fullscreen()
                                ? t('live.tile.exitFullscreen', { camera: name() })
                                : t('live.tile.fullscreen', { camera: name() })
                        }
                        onClick={toggleFullscreen}
                    >
                        <span aria-hidden="true">⛶</span>
                    </Button>

                    <a
                        class="rounded-control border border-white/20 px-2 py-1 text-2xs text-white/80 hover:border-white/40 hover:text-white"
                        href={cameraEventsUrl(props.camera.name)}
                        title={t('live.tile.lastEventTitle', { camera: name() })}
                        aria-label={t('live.tile.lastEventLabel', { camera: name() })}
                    >
                        {t('live.tile.lastEvent')}
                    </a>

                    <a
                        class="rounded-control border border-white/20 px-2 py-1 text-2xs text-white/80 hover:border-white/40 hover:text-white"
                        href={latestSnapshotUrl(props.camera.name)}
                        target="_blank"
                        rel="noreferrer"
                        title={t('live.tile.snapshotTitle')}
                        aria-label={t('live.tile.snapshotLabel', { camera: name() })}
                    >
                        {t('live.tile.snapshot')}
                    </a>
                </div>
            </footer>
        </article>
    );
}
