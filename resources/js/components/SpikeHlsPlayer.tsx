import Hls from 'hls.js';
import { createEffect, createSignal, onCleanup } from 'solid-js';

type Props = {
    src: string;
    poster?: string;
};

// SPIKE (PBI 001): minimal hls.js wrapper. The review player with exact seek,
// manifest reuse and next/prev arrives in PBI 011/015.
export default function SpikeHlsPlayer(props: Props) {
    let video!: HTMLVideoElement;
    const [error, setError] = createSignal<string | null>(null);

    createEffect(() => {
        const src = props.src;
        setError(null);

        if (!Hls.isSupported()) {
            video.src = src;
            return;
        }

        const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 90,
            maxBufferLength: 10,
            maxBufferSize: 20 * 1000 * 1000,
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
            if (!data.fatal) {
                return;
            }

            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                hls.recoverMediaError();
                return;
            }

            setError(`${data.type}: ${data.details}`);
            hls.destroy();
        });

        hls.loadSource(src);
        hls.attachMedia(video);
        onCleanup(() => hls.destroy());
    });

    return (
        <div class="space-y-2">
            <video
                ref={video}
                class="aspect-video w-full rounded-lg bg-black"
                controls
                playsinline
                muted
                preload="metadata"
                poster={props.poster}
            />
            <p class="text-xs text-slate-400">
                HLS source: <code class="text-slate-300">{props.src}</code>
            </p>
            {error() && (
                <p class="rounded border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
                    HLS playback error: {error()}
                </p>
            )}
        </div>
    );
}
