import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js';

import { cx } from '../../lib/classes';
import {
    PREFETCH_INTERVAL_MS,
    PREFETCH_WINDOW_SECONDS,
    THUMBNAIL_DEBOUNCE_MS,
    ThumbnailQueue,
    boundaryLabel,
    formatClock,
    isRecorded,
    manifestSeconds,
    nearestMarker,
    whenIdle,
    type ScrubMarker,
    type Snapshot,
} from '../../lib/scrubber';
import { thumbnailUrl } from '../../lib/thumbnails';
import { wallTime, type TimelineClip } from '../../lib/vod';
import { t } from '../../i18n';

export type ScrubberProps = {
    /** The element the player attached; the scrubber only reads and writes `currentTime`. */
    video: HTMLVideoElement | undefined;
    /** The manifest behind the element: seek math converts between the two time bases. */
    clips: readonly TimelineClip[];
    camera: string;
    /** Every event of the loaded range, for the nearest-event fallback and the delta labels. */
    markers: readonly ScrubMarker[];
    class?: string;
};

/** Below a hundredth of a frame the number on screen would not change anyway. */
const POSITION_EPSILON = 1 / 120;

/** How often a continuous drag may issue a request even without a pause. */
const MAX_WAIT_MS = 450;

/** Frames in the coarse strip that makes the preview box non-empty from the first touch. */
const COARSE_FRAMES = 24;

/** The preview box is a fixed 160×90 from the first paint, so a slow frame never shifts the page. */
const PREVIEW_WIDTH = 160;

const RAIL = 'pointer-events-none absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full';

/**
 * The review scrubber: a rAF-driven playhead, a debounced preview thumbnail per drag pause, and an
 * exact `currentTime` seek through the manifest.
 *
 * The player's `timeupdate` only fires about four times a second, which is why the position comes
 * from `requestAnimationFrame` reading `currentTime` directly. The thumbnail policy lives in
 * `lib/scrubber`: two concurrent requests, an LRU of 300 frames, and an abort for every position
 * the pointer has already left. Dragging only moves the preview — the seek happens on release — so
 * a long drag cannot make the HLS player re-buffer on every pixel.
 */
export default function Scrubber(props: ScrubberProps) {
    const [position, setPosition] = createSignal(0);
    const [pointer, setPointer] = createSignal<{ seconds: number; fraction: number } | null>(null);
    const [preview, setPreview] = createSignal<Snapshot | null>(null);
    const [dragging, setDragging] = createSignal(false);

    const queue = new ThumbnailQueue();
    const duration = createMemo(() => manifestSeconds(props.clips));
    const percent = createMemo(() => {
        const total = duration();

        if (total <= 0) {
            return 0;
        }

        return Math.min(100, Math.max(0, (position() / total) * 100));
    });

    /** A slider with nothing behind it must not pretend to be one: it leaves the tab order. */
    const usable = () => Boolean(props.video) && duration() > 0;

    let track!: HTMLDivElement;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let lastShown = -1;
    let lastRequest = Date.now();
    let coarseRunning = false;

    onMount(() => {
        const tick = () => {
            frame = requestAnimationFrame(tick);

            const element = props.video;

            if (!element) {
                return;
            }

            const next = element.currentTime;

            if (!Number.isFinite(next) || Math.abs(next - lastShown) < POSITION_EPSILON) {
                return;
            }

            lastShown = next;
            setPosition(next);
        };

        frame = requestAnimationFrame(tick);
    });

    onCleanup(() => {
        cancelAnimationFrame(frame);
        clearTimeout(debounce);
        queue.dispose();
    });

    // Prefetch both sides of the playhead while the page is idle: the first drag then lands on a
    // frame that is already in the LRU. The interval only schedules; `whenIdle` does the work.
    createEffect(() => {
        const element = props.video;

        if (!element) {
            return;
        }

        let cancelIdle: (() => void) | undefined;

        const prefetch = () => {
            // One callback queued at a time: a tick that arrives while the browser is busy must not
            // replace — and therefore cancel — the work that is already waiting.
            if (cancelIdle) {
                return;
            }

            cancelIdle = whenIdle(() => {
                cancelIdle = undefined;

                const total = duration();

                for (const offset of [-PREFETCH_WINDOW_SECONDS, PREFETCH_WINDOW_SECONDS]) {
                    const at = element.currentTime + offset;

                    if (at < 0 || (total > 0 && at > total)) {
                        continue;
                    }

                    const wall = wallTime(at * 1000, props.clips);

                    if (!isRecorded(props.clips, wall)) {
                        continue;
                    }

                    void queue.get(props.camera, wall, 'idle').catch(() => undefined);
                }

                warmCoarse(total);
            });
        };

        /**
         * A coarse strip of frames across the whole manifest, one batch at a time. Each is a
         * separate small JPEG (one ffmpeg run on the NVR, nothing is pre-generated or stored), so
         * the batch is small and low-priority; a drag aborts what is still queued, and the next
         * idle tick asks again for whatever is still missing.
         */
        const warmCoarse = (total: number) => {
            if (coarseRunning || total <= 0) {
                return;
            }

            coarseRunning = true;

            const requests: Promise<unknown>[] = [];

            for (let step = 0; step < COARSE_FRAMES; step += 1) {
                const wall = wallTime(((step + 0.5) / COARSE_FRAMES) * total * 1000, props.clips);

                if (isRecorded(props.clips, wall)) {
                    requests.push(queue.get(props.camera, wall, 'idle').catch(() => undefined));
                }
            }

            void Promise.all(requests).finally(() => {
                coarseRunning = false;
            });
        };

        const timer = setInterval(prefetch, PREFETCH_INTERVAL_MS);

        onCleanup(() => {
            clearInterval(timer);
            cancelIdle?.();
        });
    });

    const fractionAt = (clientX: number): number => {
        const rect = track.getBoundingClientRect();

        if (rect.width <= 0) {
            return 0;
        }

        return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    };

    const seek = (seconds: number) => {
        const element = props.video;
        const total = duration();

        if (!element || total <= 0) {
            return;
        }

        element.currentTime = Math.min(total, Math.max(0, seconds));
    };

    /** Move the preview and restart the debounce; no request is made until the pointer pauses. */
    const previewAt = (seconds: number) => {
        const total = duration();

        if (total <= 0) {
            return;
        }

        setPointer({ seconds, fraction: seconds / total });

        // Never an empty box: the closest frame already in memory stands in until the exact one
        // arrives. The idle prefetch below keeps a coarse set of frames across the whole manifest.
        const near = queue.nearest(props.camera, wallTime(seconds * 1000, props.clips));

        if (near) {
            setPreview(near);
        }

        // A debounce alone never fires during a long continuous drag, so the box would stay on the
        // stand-in. Past `MAX_WAIT_MS` since the last request, one goes out even while moving.
        const waited = Date.now() - lastRequest;

        clearTimeout(debounce);

        if (waited >= MAX_WAIT_MS) {
            lastRequest = Date.now();
            void loadPreview(seconds);
            return;
        }

        debounce = setTimeout(() => {
            lastRequest = Date.now();
            void loadPreview(seconds);
        }, THUMBNAIL_DEBOUNCE_MS);
    };

    const loadPreview = async (seconds: number) => {
        const wall = wallTime(seconds * 1000, props.clips);
        const nearest = nearestMarker(props.markers, wall);

        queue.setFallback(nearest ? thumbnailUrl(nearest.id) : undefined);

        try {
            const snapshot = await queue.get(props.camera, wall, 'current');
            setPreview(snapshot);
        } catch {
            // A position the pointer has already left was aborted, and a frame the queue could not
            // recover keeps the last good preview on screen: the scrubber never shows an error.
        }
    };

    const release = () => {
        setDragging(false);
        setPointer(null);
        clearTimeout(debounce);
    };

    return (
        <div class={cx('relative', props.class)}>
            <Show when={dragging() && pointer()}>
                {(point) => {
                    const wall = () => wallTime(point().seconds * 1000, props.clips);
                    // The thumbnail's centre sits exactly on the pointer. Only at the two ends of the
                    // rail is it held back by half its width, so it never hangs off the player.
                    const left = () => {
                        const width = track?.getBoundingClientRect().width ?? 0;

                        if (width <= PREVIEW_WIDTH) {
                            return width / 2;
                        }

                        const half = PREVIEW_WIDTH / 2;

                        return Math.min(width - half, Math.max(half, point().fraction * width));
                    };

                    return (
                        <div class="pointer-events-none absolute inset-x-0 bottom-full mb-10 z-30">
                            <div
                                class="absolute bottom-0 -translate-x-1/2"
                                style={{ left: `${left()}px`, width: `${PREVIEW_WIDTH}px` }}
                                data-scrubber-preview="true"
                            >
                                <div class="h-[90px] w-40 overflow-hidden rounded-control border border-line bg-black">
                                    <Show
                                        when={preview()}
                                        fallback={
                                            <div class="grid size-full place-items-center text-2xs text-fg-muted">
                                                …
                                            </div>
                                        }
                                    >
                                        {(snapshot) => (
                                            <img
                                                src={snapshot().url}
                                                alt=""
                                                width={PREVIEW_WIDTH}
                                                height={90}
                                                draggable={false}
                                                class="size-full object-cover"
                                                data-thumbnail-fallback={
                                                    snapshot().fallback ? 'true' : undefined
                                                }
                                                // A fallback that expired too leaves the neutral box
                                                // rather than a broken image.
                                                onError={() => setPreview(null)}
                                            />
                                        )}
                                    </Show>
                                </div>
                                <p class="mt-1 rounded-control bg-canvas/85 px-1 text-center font-mono text-2xs whitespace-nowrap text-fg">
                                    {formatClock(wall())}
                                    <Show when={boundaryLabel(wall(), props.markers)}>
                                        {(delta) => (
                                            <span class="ml-1 text-fg-muted">{delta()}</span>
                                        )}
                                    </Show>
                                </p>
                            </div>
                        </div>
                    );
                }}
            </Show>

            <div
                ref={track}
                role="slider"
                aria-label={t('show.scrubber.position')}
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration())}
                aria-valuenow={Math.round(position())}
                aria-valuetext={t('show.scrubber.range', {
                    from: formatClock(wallTime(position() * 1000, props.clips)),
                    to: formatClock(wallTime(duration() * 1000, props.clips)),
                })}
                aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight PageUp PageDown Home End"
                aria-disabled={usable() ? undefined : 'true'}
                tabindex={usable() ? 0 : -1}
                class="relative h-6 cursor-pointer touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                onPointerDown={(event) => {
                    if (event.pointerType === 'mouse' && event.button !== 0) {
                        return;
                    }

                    event.preventDefault();
                    track.setPointerCapture(event.pointerId);
                    setDragging(true);

                    const seconds = fractionAt(event.clientX) * duration();
                    previewAt(seconds);
                    seek(seconds);
                }}
                onPointerMove={(event) => {
                    if (!dragging()) {
                        return;
                    }

                    previewAt(fractionAt(event.clientX) * duration());
                }}
                onPointerUp={(event) => {
                    if (!dragging()) {
                        return;
                    }

                    seek(fractionAt(event.clientX) * duration());
                    release();

                    if (track.hasPointerCapture(event.pointerId)) {
                        track.releasePointerCapture(event.pointerId);
                    }
                }}
                onPointerCancel={release}
                onLostPointerCapture={release}
                onKeyDown={(event) => {
                    const step = event.shiftKey ? 10 : 1;
                    const live = props.video?.currentTime;
                    const base = Number.isFinite(live) ? (live as number) : position();
                    let target: number | null = null;

                    switch (event.key) {
                        case 'ArrowLeft':
                            target = base - step;
                            break;
                        case 'ArrowRight':
                            target = base + step;
                            break;
                        case 'PageDown':
                            target = base - 10;
                            break;
                        case 'PageUp':
                            target = base + 10;
                            break;
                        case 'Home':
                            target = 0;
                            break;
                        case 'End':
                            target = duration();
                            break;
                        default:
                            return;
                    }

                    event.preventDefault();
                    seek(target);
                }}
            >
                <div class={cx(RAIL, 'inset-x-0 bg-surface-overlay')} />
                <div
                    class={cx(RAIL, 'left-0 bg-accent')}
                    style={{ width: `${percent()}%` }}
                    data-scrubber-progress="true"
                />
                <div
                    class="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-canvas"
                    style={{ left: `${percent()}%` }}
                />
            </div>
        </div>
    );
}
