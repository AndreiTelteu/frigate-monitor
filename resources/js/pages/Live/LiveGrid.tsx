/**
 * The Live page body: layout controls, the max-4 stream queue and the tiles.
 *
 * The queue is a pure function of the order cameras became visible (`selectLiveStreams`), so a
 * fifth tile never opens a fifth WebSocket: the camera that has been visible longest is evicted
 * and its tile says so.
 */

import { For, Show, createEffect, createMemo, createSignal, onMount } from 'solid-js';

import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import EmptyState from '../../components/ui/EmptyState';
import { cx } from '../../lib/classes';
import {
    LIVE_LAYOUTS,
    MAX_LIVE_STREAMS,
    layoutClasses,
    parseLayout,
    readStoredLayout,
    selectLiveStreams,
    storeLayout,
    type LiveCamera,
    type LiveCameraStreams,
    type LiveCodecs,
    type LiveGo2rtcStatus,
    type LiveLatencyMode,
    type LiveLayout,
} from '../../lib/live';

import LiveTile from './LiveTile';
import type { LivePlayerFactory } from './player';

export type LivePageProps = {
    cameras: LiveCamera[];
    streams: Record<string, LiveCameraStreams>;
    codecs: Record<string, LiveCodecs>;
    layout: LiveLayout;
    latencyMode: LiveLatencyMode;
    go2rtcStatus: LiveGo2rtcStatus;
    /** Test seam: the page leaves it unset and the tiles use go2rtc. */
    createPlayer?: LivePlayerFactory;
};

export default function LiveGrid(props: LivePageProps) {
    const [layout, setLayout] = createSignal<LiveLayout>(parseLayout(props.layout));
    const [visible, setVisible] = createSignal<string[]>([]);
    const [audio, setAudio] = createSignal<string | null>(null);

    // The server only knows the default; the stored choice wins on the client (PBI 025 moves it to
    // settings, which is also why a missing `localStorage` is not an error here).
    onMount(() => {
        const stored = readStoredLayout(window.localStorage);

        if (stored !== layout()) {
            setLayout(stored);
        }
    });

    const chooseLayout = (next: LiveLayout) => {
        setLayout(next);
        storeLayout(window.localStorage, next);
    };

    const active = createMemo(() => selectLiveStreams(visible(), MAX_LIVE_STREAMS));

    const streamsFor = (camera: LiveCamera): LiveCameraStreams =>
        props.streams?.[camera.name] ?? { main: camera.name, sub: null };

    // Only a tile that holds a stream slot can own the audio lane; scrolling it away frees it.
    createEffect(() => {
        const owner = audio();

        if (owner && !active().active.includes(owner)) {
            setAudio(null);
        }
    });

    let pendingVisibility = new Map<string, boolean>();
    let flushScheduled = false;

    const flushVisibility = () => {
        flushScheduled = false;

        if (pendingVisibility.size === 0) {
            return;
        }

        const pending = pendingVisibility;
        pendingVisibility = new Map();

        setVisible((current) => {
            let next = current;

            for (const [camera, shown] of pending) {
                if (shown) {
                    next = next.includes(camera) ? next : [...next, camera];
                } else {
                    next = next.filter((entry) => entry !== camera);
                }
            }

            return next;
        });
    };

    const setCameraVisible = (camera: string, shown: boolean) => {
        pendingVisibility.set(camera, shown);

        if (!flushScheduled) {
            flushScheduled = true;
            // One observer callback per tile; batching them into a single `visible` write means the
            // queue settles on four before any tile sees its slot, so a burst of six visible tiles
            // never opens six sockets for a frame.
            queueMicrotask(flushVisibility);
        }
    };

    const summary = createMemo(() => {
        const { active: streaming, queued } = active();

        return queued.length > 0
            ? `${props.cameras.length} cameras · ${streaming.length} streaming · ${queued.length} queued`
            : `${props.cameras.length} cameras · ${streaming.length} streaming`;
    });

    return (
        <section class="space-y-4">
            <header class="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h1 class="text-2xl font-semibold tracking-tight text-fg">Live</h1>
                <p class="text-sm text-fg-muted">{summary()}</p>

                <div class="ml-auto flex items-center gap-1" role="group" aria-label="Grid layout">
                    <For each={LIVE_LAYOUTS}>
                        {(option) => (
                            <Button
                                variant={layout() === option ? 'secondary' : 'ghost'}
                                size="sm"
                                aria-pressed={layout() === option}
                                onClick={() => chooseLayout(option)}
                            >
                                {option.replace('x', '×')}
                            </Button>
                        )}
                    </For>
                </div>
            </header>

            <Show when={!props.go2rtcStatus.ok}>
                <div
                    class="flex flex-wrap items-center gap-2 rounded-panel border border-warning/40 bg-warning/8 px-3 py-2"
                    role="status"
                >
                    <Badge tone="warning">go2rtc unavailable</Badge>
                    <p class="text-xs text-fg-muted">
                        The stream list could not be read, so every tile falls back to its latest
                        snapshot.
                        <Show when={props.go2rtcStatus.message}>
                            {(message) => <span class="text-fg-subtle"> {message()}</span>}
                        </Show>
                    </p>
                </div>
            </Show>

            <Show
                when={props.cameras.length > 0}
                fallback={
                    <EmptyState
                        title="No cameras"
                        description="Frigate reported no camera and go2rtc restreams none, so there is nothing to watch. The sync creates cameras from the NVR's config."
                    />
                }
            >
                <div class={cx('grid gap-3', layoutClasses(layout()))}>
                    <For each={props.cameras}>
                        {(camera) => (
                            <LiveTile
                                camera={camera}
                                streams={streamsFor(camera)}
                                codecs={props.codecs ?? {}}
                                latencyMode={props.latencyMode}
                                active={active().active.includes(camera.name)}
                                queued={!active().active.includes(camera.name) && visible().includes(camera.name)}
                                audio={audio() === camera.name}
                                onAudioChange={(enabled) => setAudio(enabled ? camera.name : null)}
                                onVisibleChange={(shown) => setCameraVisible(camera.name, shown)}
                                createPlayer={props.createPlayer}
                            />
                        )}
                    </For>
                </div>
            </Show>

            <p class="text-2xs text-fg-subtle">
                Tiles start when they scroll into view; at most {MAX_LIVE_STREAMS} streams run at
                once. Only one tile plays audio — unmuting another moves the lane. Double-click a
                tile for fullscreen.
            </p>
        </section>
    );
}
