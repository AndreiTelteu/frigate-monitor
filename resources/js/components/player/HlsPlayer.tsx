import Hls from 'hls.js';
import { For, Show, createEffect, createSignal, createUniqueId, onCleanup, splitProps } from 'solid-js';

import { cx } from '../../lib/classes';
import Button from '../ui/Button';
import ErrorState from '../ui/ErrorState';
import Select from '../ui/Select';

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
    class?: string;
};

const NETWORK_RETRY_LIMIT = 2;
const NETWORK_RETRY_BASE_DELAY_MS = 500;
const MEDIA_RECOVERY_LIMIT = 1;

const PLAYBACK_RATES = [0.5, 1, 1.5, 2, 4];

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
        startPosition: startAt,
        abrEwmaDefaultEstimate: 5_000_000,
    };
}

type Phase = 'loading' | 'ready' | 'error';
type PlayerError = { title: string; message: string; details?: string };

export default function HlsPlayer(props: HlsPlayerProps) {
    const [local] = splitProps(props, ['src', 'startAt', 'poster', 'onReady', 'class']);

    let video!: HTMLVideoElement;
    // The element survives an instance recreation, but a MediaSource load resets `playbackRate`
    // to the default, so both choices are captured in cleanup and re-applied after the attach.
    let preservedRate = 1;
    let preservedMuted = true;

    const [phase, setPhase] = createSignal<Phase>('loading');
    const [error, setError] = createSignal<PlayerError | null>(null);
    const [playing, setPlaying] = createSignal(false);
    const [muted, setMuted] = createSignal(true);
    const [rate, setRate] = createSignal(1);
    const [retryKey, setRetryKey] = createSignal(0);

    const speedLabelId = createUniqueId();

    let native = false;
    let nativeStart: number | undefined;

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

            local.onReady?.(video);
            onCleanup(() => {
                preservedRate = video.playbackRate;
                preservedMuted = video.muted;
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

        const applyPreserved = () => {
            video.playbackRate = preservedRate;
            video.muted = preservedMuted;
        };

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
                    'Unsupported video codec',
                    'The browser cannot decode this recording. Reload with the camera’s sub-stream manifest if one is available.',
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
                    'Playback failed',
                    'The browser stopped on a media error after one recovery attempt.',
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
                    'Recording unavailable',
                    `The manifest or its segments did not load after ${NETWORK_RETRY_LIMIT} retries.`,
                    `${data.type}: ${data.details}`,
                );
                return;
            }

            fail('Playback failed', 'The player stopped on an unexpected error.', `${data.type}: ${data.details}`);
        });

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
            applyPreserved();
            local.onReady?.(video, hls);
        });

        hls.loadSource(src);
        hls.attachMedia(video);
        applyPreserved();

        onCleanup(() => {
            preservedRate = video.playbackRate;
            preservedMuted = video.muted;

            if (retryTimer !== undefined) {
                clearTimeout(retryTimer);
            }

            hls.destroy();
        });
    });

    createEffect(() => {
        video.playbackRate = rate();
    });

    createEffect(() => {
        video.muted = muted();
    });

    const togglePlayback = () => {
        if (!video.paused) {
            video.pause();
            return;
        }

        void Promise.resolve(video.play()).catch((reason: unknown) => {
            setPhase('error');
            setError({
                title: 'Playback blocked',
                message: 'The browser refused to start playback.',
                details: String(reason),
            });
        });
    };

    const toggleMute = () => setMuted((current) => !current);

    const retry = () => {
        setError(null);
        setPhase('loading');
        setRetryKey((key) => key + 1);
    };

    return (
        <div
            class={cx('overflow-hidden rounded-panel border border-line bg-black', local.class)}
            role="group"
            aria-label="Recording player"
            aria-busy={phase() === 'loading'}
            tabindex="0"
            aria-keyshortcuts="Space K M"
            onKeyDown={(event) => {
                if (event.target !== event.currentTarget) {
                    return;
                }

                const key = event.key.toLowerCase();

                if (event.key === ' ' || key === 'k') {
                    event.preventDefault();
                    togglePlayback();
                    return;
                }

                if (key === 'm') {
                    event.preventDefault();
                    toggleMute();
                }
            }}
        >
            <div class="relative">
                <video
                    ref={video}
                    class="aspect-video w-full bg-black"
                    playsinline
                    muted
                    preload="metadata"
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
                    onRateChange={() => setRate(video.playbackRate)}
                    onVolumeChange={() => setMuted(video.muted)}
                    onError={() => {
                        if (!native) {
                            return;
                        }

                        setPhase('error');
                        setError({
                            title: 'Playback failed',
                            message: 'The browser could not load this HLS stream natively.',
                            details: video.error?.message,
                        });
                    }}
                />

                <Show when={phase() === 'loading'}>
                    <div
                        class="pointer-events-none absolute inset-0 grid place-items-center bg-canvas/30"
                        role="status"
                    >
                        <span
                            class="size-8 animate-spin rounded-full border-2 border-line-strong border-t-accent"
                            aria-hidden="true"
                        />
                        <span class="sr-only">Loading recording…</span>
                    </div>
                </Show>

                <Show when={error()}>
                    {(playerError) => (
                        <div class="absolute inset-0 overflow-auto bg-canvas/90 p-4">
                            <ErrorState
                                class="mx-auto max-w-md"
                                title={playerError().title}
                                message={playerError().message}
                                details={playerError().details}
                                onRetry={retry}
                                retryLabel="Reload player"
                            />
                        </div>
                    )}
                </Show>
            </div>

            <Show when={!error()}>
                <div class="flex items-center gap-2 border-t border-line bg-surface/90 px-3 py-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label={playing() ? 'Pause' : 'Play'}
                        onClick={togglePlayback}
                    >
                        <span aria-hidden="true">{playing() ? '❚❚' : '▶'}</span>
                    </Button>

                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Mute"
                        aria-pressed={muted()}
                        onClick={toggleMute}
                    >
                        <span aria-hidden="true">{muted() ? '🔇' : '🔊'}</span>
                    </Button>

                    <div class="ml-auto flex items-center gap-2 text-xs text-fg-muted">
                        <span id={speedLabelId}>Speed</span>
                        <div class="w-20">
                            <Select
                                class="h-8 py-1 pr-7 text-xs"
                                value={String(rate())}
                                aria-labelledby={speedLabelId}
                                onChange={(event) => setRate(Number(event.currentTarget.value))}
                            >
                                <For each={PLAYBACK_RATES}>
                                    {(value) => <option value={String(value)}>{value}×</option>}
                                </For>
                            </Select>
                        </div>
                    </div>
                </div>
            </Show>
        </div>
    );
}
