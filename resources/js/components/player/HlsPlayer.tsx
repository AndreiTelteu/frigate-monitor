import Hls from 'hls.js';
import {
    For,
    Show,
    createEffect,
    createMemo,
    createSignal,
    createUniqueId,
    onCleanup,
    onMount,
    splitProps,
    untrack,
    type JSX,
} from 'solid-js';

import { cx } from '../../lib/classes';
import { t } from '../../i18n';
import ErrorState from '../ui/ErrorState';
import Select from '../ui/Select';

import Icon from './icons';
import { allowsRepeat, seekMedia, shortcutFor, stepFrame } from './keyboard';
import { PLAYBACK_RATES, clampPlaybackRate } from './modes';

/**
 * A VOD player that starts at an exact manifest offset.
 *
 * `startPosition` is read only when hls.js is constructed, so a new source (or a new offset) means
 * a new `Hls` instance: the effect below destroys the previous one in cleanup instead of seeking
 * after `MANIFEST_PARSED`, which would show the first frames of the manifest before jumping.
 */
export type HlsPlayerProps = {
    /** Complete manifest URL, built by the server (`/frigate/vod/...`). */
    src: string;
    /** Offset inside that manifest, in seconds — `manifestTime(...) / 1000`, never wall time. */
    startAt?: number;
    poster?: string;
    onReady?: (video: HTMLVideoElement, hls?: Hls) => void;
    /** Controlled speed; the player keeps its own choice when this is omitted. */
    rate?: number;
    onRateChange?: (rate: number) => void;
    /** Controlled mute; the player keeps its own choice when this is omitted. */
    muted?: boolean;
    onMutedChange?: (muted: boolean) => void;
    class?: string;
    /** Rendered inside the surface above the controls (the scrubber), so fullscreen keeps it. */
    children?: JSX.Element;
};

const CONTROL =
    'grid size-11 place-items-center rounded-full text-fg-muted transition-colors hover:bg-surface-overlay ' +
    'hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent';

const NETWORK_RETRY_LIMIT = 2;
const NETWORK_RETRY_BASE_DELAY_MS = 500;
const MEDIA_RECOVERY_LIMIT = 1;

/** The browser cannot decode these codecs, so retrying cannot help. */
const INCOMPATIBLE_CODEC_DETAILS: ReadonlySet<string> = new Set<string>([
    Hls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR,
    Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR,
]);

/** VOD tuning from IMPLEMENTATION_PLAN §7.6. */
function hlsConfig(startAt: number | undefined) {
    return {
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90,
        maxBufferLength: 10,
        maxBufferSize: 20 * 1000 * 1000,
        // No `progressive: true`: nginx-vod writes one moof/mdat pair per segment (a real 13 s
        // segment is 11 MB), and hls.js appends only complete pairs, so streaming gains nothing.
        startPosition: startAt,
        abrEwmaDefaultEstimate: 5_000_000,
    };
}

type Phase = 'loading' | 'ready' | 'error';
type PlayerError = { title: string; message: string; details?: string };

export default function HlsPlayer(props: HlsPlayerProps) {
    const [local] = splitProps(props, [
        'src',
        'startAt',
        'poster',
        'onReady',
        'rate',
        'onRateChange',
        'muted',
        'onMutedChange',
        'class',
        'children',
    ]);

    let video!: HTMLVideoElement;
    let surface!: HTMLDivElement;

    const [phase, setPhase] = createSignal<Phase>('loading');
    const [error, setError] = createSignal<PlayerError | null>(null);
    const [playing, setPlaying] = createSignal(false);
    const [ownMuted, setOwnMuted] = createSignal(true);
    const [ownRate, setOwnRate] = createSignal(1);
    const [retryKey, setRetryKey] = createSignal(0);
    const [fullscreen, setFullscreen] = createSignal(false);
    const [pip, setPip] = createSignal(false);

    const speedLabelId = createUniqueId();

    const rate = () => local.rate ?? ownRate();
    const muted = () => local.muted ?? ownMuted();

    /**
     * The one polite announcement of the player. Buffering, play/pause and speed all go through it
     * so a screen reader hears the state once, and an error is left to `ErrorState` — that panel is
     * a live region of its own, so reporting it here too would say everything twice.
     */
    const status = createMemo(() => {
        if (error()) {
            return '';
        }

        if (phase() === 'loading') {
            return t('show.player.loading');
        }

        return playing() ? t('show.player.playingAt', { rate: rate() }) : t('show.player.paused');
    });

    const changeRate = (value: number) => {
        const next = clampPlaybackRate(value);

        setOwnRate(next);
        local.onRateChange?.(next);
    };

    const changeMuted = (value: boolean) => {
        setOwnMuted(value);
        local.onMutedChange?.(value);
    };

    let native = false;
    let nativeStart: number | undefined;

    // A new MediaSource resets both properties to their defaults, so the user's choices are
    // re-applied after every attach. `untrack` is essential: a reactive read here would make the
    // Hls effect depend on the speed and recreate the instance on every change.
    const applyChoices = () => {
        video.playbackRate = untrack(rate);
        video.muted = untrack(muted);
    };

    createEffect(() => {
        const src = local.src;
        const startAt = local.startAt;
        retryKey(); // a retry rebuilds the instance, even for the same source

        setPhase('loading');
        setError(null);
        nativeStart = startAt;

        if (!Hls.isSupported()) {
            // iOS before 17.1 and any browser without MediaSource: native HLS. Seeking there is
            // imprecise, which is exactly why hls.js is preferred whenever it is supported.
            native = true;
            video.src = src;
            if (retryKey() > 0) {
                video.load();
            }
            applyChoices();

            local.onReady?.(video);
            onCleanup(() => {
                // A detached <video> keeps playing; resetting the source is what stops it.
                video.pause();
                video.removeAttribute('src');
                video.load();
            });
            return;
        }

        native = false;

        let networkRetries = 0;
        let mediaRecoveries = 0;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;

        const hls = new Hls(hlsConfig(startAt));

        const fail = (title: string, message: string, details?: string) => {
            setPhase('error');
            setError({ title, message, details });
        };

        hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal) {
                return;
            }

            // Codec failures arrive as MEDIA_ERROR too, so they are checked before recovery.
            if (INCOMPATIBLE_CODEC_DETAILS.has(data.details)) {
                // No retry: the same segments would fail again. A `sub`-stream manifest has to be
                // requested from the server and passed in as `src`; the client never builds it.
                fail(
                    t('show.player.unsupportedCodec.title'),
                    t('show.player.unsupportedCodec.message'),
                    `${data.type}: ${data.details}`,
                );
                return;
            }

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                if (mediaRecoveries < MEDIA_RECOVERY_LIMIT) {
                    mediaRecoveries += 1;
                    hls.recoverMediaError();
                    return;
                }

                fail(
                    t('show.player.failed.title'),
                    t('show.player.failed.media'),
                    `${data.type}: ${data.details}`,
                );
                return;
            }

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                if (networkRetries < NETWORK_RETRY_LIMIT) {
                    const attempt = networkRetries;
                    networkRetries += 1;
                    retryTimer = setTimeout(
                        () => hls.startLoad(),
                        NETWORK_RETRY_BASE_DELAY_MS * 2 ** attempt,
                    );
                    return;
                }

                fail(
                    t('show.player.unavailable.title'),
                    t('show.player.unavailable.message', { count: NETWORK_RETRY_LIMIT }),
                    `${data.type}: ${data.details}`,
                );
                return;
            }

            fail(t('show.player.failed.title'), t('show.player.failed.unexpected'), `${data.type}: ${data.details}`);
        });

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
            applyChoices();
            local.onReady?.(video, hls);
        });

        hls.loadSource(src);
        hls.attachMedia(video);
        applyChoices();

        onCleanup(() => {
            if (retryTimer !== undefined) {
                clearTimeout(retryTimer);
            }

            hls.destroy();
        });
    });

    // The player is the only writer of `playbackRate` and `muted`, so the element's
    // `ratechange`/`volumechange` are deliberately not mirrored back: `attachMedia` transiently
    // resets them and would erase the chosen values before `applyChoices` restores them.
    createEffect(() => {
        video.playbackRate = rate();
    });

    createEffect(() => {
        video.muted = muted();
    });

    onMount(() => {
        const syncFullscreen = () => setFullscreen(document.fullscreenElement === surface);
        const enteredPip = () => setPip(true);
        const leftPip = () => setPip(false);

        document.addEventListener('fullscreenchange', syncFullscreen);
        video.addEventListener('enterpictureinpicture', enteredPip);
        video.addEventListener('leavepictureinpicture', leftPip);

        onCleanup(() => {
            document.removeEventListener('fullscreenchange', syncFullscreen);
            video.removeEventListener('enterpictureinpicture', enteredPip);
            video.removeEventListener('leavepictureinpicture', leftPip);
        });
    });

    const togglePlayback = () => {
        if (!video.paused) {
            video.pause();
            return;
        }

        void Promise.resolve(video.play()).catch((reason: unknown) => {
            setPhase('error');
            setError({
                title: t('show.player.blocked.title'),
                message: t('show.player.blocked.message'),
                details: String(reason),
            });
        });
    };

    const toggleMute = () => changeMuted(!muted());

    const toggleFullscreen = () => {
        if (document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => undefined);
            return;
        }

        void surface.requestFullscreen?.().catch(() => undefined);
    };

    const pipAvailable = () =>
        typeof document !== 'undefined' &&
        document.pictureInPictureEnabled === true &&
        typeof video?.requestPictureInPicture === 'function';

    const togglePip = async () => {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture?.();
                return;
            }

            await video.requestPictureInPicture?.();
        } catch {
            // PiP is a convenience: a refusal (no user gesture, DRM, an embedded webview) leaves
            // normal playback untouched, so it does not deserve an error panel.
        }
    };

    const retry = () => {
        setError(null);
        setPhase('loading');
        setRetryKey((key) => key + 1);
    };

    return (
        <div
            ref={surface}
            class={cx('overflow-hidden rounded-panel border border-line bg-black', local.class)}
            role="group"
            aria-label={t('show.player.recording')}
            aria-keyshortcuts="Space K M F ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight , . 1 2 3 4"
            data-player-surface="true"
            tabindex="0"
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) {
                    return;
                }

                const shortcut = shortcutFor(event);

                if (!shortcut || (event.repeat && !allowsRepeat(shortcut))) {
                    return;
                }

                switch (shortcut.kind) {
                    case 'toggle-play':
                        togglePlayback();
                        break;
                    case 'toggle-mute':
                        toggleMute();
                        break;
                    case 'set-rate':
                        changeRate(shortcut.rate);
                        break;
                    case 'seek':
                        seekMedia(video, shortcut.seconds);
                        break;
                    case 'step-frame':
                        stepFrame(video, shortcut.direction);
                        break;
                    default:
                        // Fullscreen and prev/next belong to the page, which owns the surface and
                        // the event list; leaving them unhandled lets the window listener act.
                        return;
                }

                event.preventDefault();
                event.stopPropagation();
            }}
        >
            <Show when={status()}>
                <p class="sr-only" role="status" aria-live="polite" data-player-status="true">
                    {status()}
                </p>
            </Show>

            {/* Tapping the picture plays or pauses: the gesture every phone user already knows. */}
            <div
                class="relative cursor-pointer"
                aria-busy={phase() === 'loading'}
                onClick={() => {
                    if (!error()) {
                        togglePlayback();
                    }
                }}
            >
                <video
                    ref={video}
                    class="aspect-video w-full bg-black"
                    playsinline
                    muted
                    autoplay
                    preload="auto"
                    poster={local.poster}
                    onLoadedData={() => {
                        if (!error()) {
                            setPhase('ready');
                        }
                    }}
                    onLoadedMetadata={() => {
                        if (native && nativeStart !== undefined) {
                            video.currentTime = nativeStart;
                        }
                    }}
                    onPlaying={() => {
                        setPlaying(true);

                        if (!error()) {
                            setPhase('ready');
                        }
                    }}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                    onWaiting={() => {
                        if (!error()) {
                            setPhase('loading');
                        }
                    }}
                    onError={() => {
                        if (!native) {
                            return;
                        }

                        setPhase('error');
                        setError({
                            title: t('show.player.failed.title'),
                            message: t('show.player.failed.native'),
                            details: video.error?.message,
                        });
                    }}
                />

                <Show when={phase() === 'loading'}>
                    <div
                        class="pointer-events-none absolute inset-0 grid place-items-center bg-canvas/30"
                        data-player-loading="true"
                        aria-hidden="true"
                    >
                        <span class="size-8 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
                    </div>
                </Show>

                {/* Decorative: the labelled Play button below is the control; this one only says
                    "tap here" on the picture itself. */}
                <Show when={phase() === 'ready' && !playing() && !error()}>
                    <div
                        class="pointer-events-none absolute inset-0 grid place-items-center"
                        data-player-cue="true"
                        aria-hidden="true"
                    >
                        <span class="grid size-16 place-items-center rounded-full bg-black/55 text-white shadow-lg ring-1 ring-white/20">
                            <Icon name="play" class="ml-0.5 size-8" />
                        </span>
                    </div>
                </Show>

                <Show when={error()}>
                    {(playerError) => (
                        <div
                            class="absolute inset-0 cursor-auto overflow-auto bg-canvas/90 p-4"
                            onClick={(event) => event.stopPropagation()}
                        >
                            <ErrorState
                                class="mx-auto max-w-md"
                                title={playerError().title}
                                message={playerError().message}
                                details={playerError().details}
                                onRetry={retry}
                                retryLabel={t('show.player.reload')}
                            />
                        </div>
                    )}
                </Show>
            </div>

            <Show when={!error()}>
                <div class="border-t border-line bg-surface">
                    {/* The scrubber lives inside the surface so it survives fullscreen. */}
                    <Show when={local.children}>
                        <div class="px-4 pt-1">{local.children}</div>
                    </Show>

                    <div class="flex items-center justify-between gap-1 px-2 pb-2">
                        <div class="flex items-center">
                            <button
                                type="button"
                                class={CONTROL}
                                aria-label={t('show.player.back10')}
                                onClick={() => seekMedia(video, -10)}
                            >
                                <Icon name="back10" />
                            </button>

                            <button
                                type="button"
                                class="grid size-12 place-items-center rounded-full bg-accent text-accent-fg transition-colors hover:bg-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                                aria-label={playing() ? t('show.player.pause') : t('show.player.play')}
                                onClick={togglePlayback}
                            >
                                <Icon name={playing() ? 'pause' : 'play'} class="size-6" />
                            </button>

                            <button
                                type="button"
                                class={CONTROL}
                                aria-label={t('show.player.forward10')}
                                onClick={() => seekMedia(video, 10)}
                            >
                                <Icon name="forward10" />
                            </button>
                        </div>

                        <div class="flex items-center">
                            <button
                                type="button"
                                class={CONTROL}
                                aria-label={muted() ? t('show.player.unmute') : t('show.player.mute')}
                                onClick={toggleMute}
                            >
                                <Icon name={muted() ? 'muted' : 'volume'} />
                            </button>

                            <span id={speedLabelId} class="sr-only">
                                {t('show.player.speed')}
                            </span>
                            <Select
                                class="h-11 w-[4.5rem] rounded-full border-transparent bg-transparent px-3 py-0 pr-6 text-sm font-semibold tabular-nums"
                                aria-labelledby={speedLabelId}
                                onChange={(event) => changeRate(Number(event.currentTarget.value))}
                            >
                                <For each={PLAYBACK_RATES}>
                                    {(value) => (
                                        <option value={String(value)} selected={value === rate()}>
                                            {value}×
                                        </option>
                                    )}
                                </For>
                            </Select>

                            <Show when={pipAvailable()}>
                                <button
                                    type="button"
                                    class={cx(CONTROL, 'hidden sm:grid')}
                                    aria-label={pip() ? t('show.player.exitPip') : t('show.player.pip')}
                                    onClick={() => void togglePip()}
                                >
                                    <Icon name="pip" />
                                </button>
                            </Show>

                            <button
                                type="button"
                                class={CONTROL}
                                aria-label={fullscreen() ? t('show.player.exitFullscreen') : t('show.player.fullscreen')}
                                onClick={toggleFullscreen}
                            >
                                <Icon name={fullscreen() ? 'exitFullscreen' : 'fullscreen'} />
                            </button>
                        </div>
                    </div>
                </div>
            </Show>
        </div>
    );
}
