import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';

import { cx } from '../../lib/classes';
import {
    HOVER_PREVIEW_DELAY_MS,
    hasPriority,
    previewUrl,
    thumbnailUrl,
} from '../../lib/thumbnails';

export type ThumbnailProps = {
    /** Frigate event id. It is the only input to the media URLs, so a re-render keeps the same src. */
    eventId: string;
    alt: string;
    /** Card position in the grid: the leading cards are eager and high priority, the rest lazy. */
    index: number;
    /** Off by default — every hover starts an ffmpeg job on the Frigate host. */
    hoverPreview?: boolean;
    class?: string;
};

const BOX = 'relative aspect-video w-full overflow-hidden bg-surface-raised';
const PLACEHOLDER = 'flex h-full w-full items-center justify-center text-2xs text-fg-subtle';
const IMAGE = 'h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]';

/**
 * A fixed 16:9 thumbnail box: the box is sized by its aspect ratio and the `width`/`height`
 * attributes on the image, so a slow or failed image never moves the card.
 */
export default function Thumbnail(props: ThumbnailProps) {
    // The failure is remembered per URL, not per component: a virtualized card can be reused for
    // another event, and a new id deserves a fresh request.
    const [failedSource, setFailedSource] = createSignal('');
    const [previewing, setPreviewing] = createSignal(false);

    let timer: ReturnType<typeof setTimeout> | undefined;

    const src = createMemo(() => thumbnailUrl(props.eventId));
    const preview = createMemo(() => previewUrl(props.eventId));
    const failed = createMemo(() => src() !== '' && failedSource() === src());
    const visible = createMemo(() => src() !== '' && !failed());

    onCleanup(() => clearTimeout(timer));

    createEffect(
        on(src, () => {
            clearTimeout(timer);
            setPreviewing(false);
        }),
    );

    const startPreview = () => {
        if (!props.hoverPreview || !visible()) {
            return;
        }

        clearTimeout(timer);
        timer = setTimeout(() => setPreviewing(true), HOVER_PREVIEW_DELAY_MS);
    };

    const stopPreview = () => {
        clearTimeout(timer);
        setPreviewing(false);
    };

    return (
        <div class={cx(BOX, props.class)} onMouseEnter={startPreview} onMouseLeave={stopPreview}>
            <Show
                when={visible()}
                fallback={
                    <div class={PLACEHOLDER} aria-hidden="true">
                        no thumbnail
                    </div>
                }
            >
                <img
                    src={src()}
                    alt={props.alt}
                    width="640"
                    height="360"
                    loading={hasPriority(props.index) ? 'eager' : 'lazy'}
                    decoding="async"
                    fetchpriority={hasPriority(props.index) ? 'high' : undefined}
                    class={IMAGE}
                    onError={() => setFailedSource(src())}
                />
            </Show>

            <Show when={previewing() && visible()}>
                <img
                    src={preview()}
                    alt=""
                    aria-hidden="true"
                    decoding="async"
                    class="absolute inset-0 h-full w-full object-cover"
                    onError={stopPreview}
                />
            </Show>
        </div>
    );
}
