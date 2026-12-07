/**
 * The Solid lifecycle around one MSE player.
 *
 * One effect owns the connection: a new stream, or a bumped `generation`, destroys the previous
 * player and creates the next; a null stream means "this tile must not run" and leaves the
 * container empty. Audio is applied by a second effect, so muting a tile never reconnects it.
 */

import { createEffect, createSignal, onCleanup } from 'solid-js';

import { mseSocketUrl } from '../../lib/live';

import { createGo2rtcPlayer, type LivePlayer, type LivePlayerFactory } from './player';

export type Go2rtcState = 'idle' | 'connecting' | 'playing' | 'error';

export type UseGo2rtcOptions = {
    /** go2rtc stream name, or null when the tile is inactive, queued or blocked by its codec. */
    stream: () => string | null;
    /** Element that receives the player. */
    container: () => HTMLElement | undefined;
    /** True only for the single tile that owns the audio lane. */
    audio: () => boolean;
    /** Bumped by the tile to force a clean reconnect (retry, variant change is a stream change). */
    generation: () => number;
    /** Test seam: the page passes nothing and gets the vendored go2rtc client. */
    factory?: LivePlayerFactory;
    /** A stream that has not produced a frame by then is reported as failed. */
    startTimeoutMs?: number;
    onReady?: (readyMs: number) => void;
    onError?: (message: string) => void;
};

const DEFAULT_START_TIMEOUT_MS = 8_000;

export function useGo2rtc(options: UseGo2rtcOptions) {
    const [state, setState] = createSignal<Go2rtcState>('idle');
    const [readyMs, setReadyMs] = createSignal<number | null>(null);
    // Re-applying audio after a reconnect: the audio effect reads the revision, not the connection.
    const [revision, setRevision] = createSignal(0);

    let player: LivePlayer | undefined;

    createEffect(() => {
        const stream = options.stream();
        const container = options.container();
        options.generation();

        setReadyMs(null);

        if (!stream || !container) {
            setState('idle');
            setRevision((value) => value + 1);

            return;
        }

        setState('connecting');

        const startedAt = Date.now();
        const timeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
        let settled = false;

        const fail = (message: string) => {
            if (settled) {
                return;
            }

            settled = true;
            clearTimeout(timer);
            setState('error');
            options.onError?.(message);
        };

        const timer = setTimeout(
            () => fail(`The stream did not start within ${Math.round(timeoutMs / 1_000)} s.`),
            timeoutMs,
        );

        const factory = options.factory ?? createGo2rtcPlayer;

        player = factory(
            container,
            { url: mseSocketUrl(stream) },
            {
                onPlaying: () => {
                    if (settled) {
                        return;
                    }

                    settled = true;
                    clearTimeout(timer);
                    setReadyMs(Date.now() - startedAt);
                    setState('playing');
                    options.onReady?.(Date.now() - startedAt);
                },
                onError: fail,
            },
        );

        onCleanup(() => {
            clearTimeout(timer);
            player?.destroy();
            player = undefined;
        });

        // Last: the audio effect now reads the new player and applies the tile's lane.
        setRevision((value) => value + 1);
    });

    createEffect(() => {
        const enabled = options.audio();
        revision();

        player?.setAudioEnabled(enabled);
    });

    return { state, readyMs };
}
