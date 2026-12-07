/**
 * The only module that knows the MSE client is go2rtc's `<video-rtc>` custom element.
 *
 * The rest of the Live view talks to [`LivePlayer`]: mount into a container, mute/unmute, destroy.
 * This file also owns the socket-reconnect policy, because that is the one lifecycle the element
 * would otherwise handle on its own fixed cadence. A newer `video-rtc.js`, or a different MSE
 * client, is therefore a change in this file and its declaration — never in the page, the hook or
 * the tests.
 */

import { reconnectPlan } from '../../lib/live';
import { VideoRTC } from '../../vendor/video-rtc.js';

/**
 * The reconnect slot the upstream element uses. `onclose`/`onopen` sit on the prototype, so the
 * adapter can wrap them without patching the vendored file.
 */
type Reconnectable = {
    connectTS: number;
    reconnectTID: number;
    onclose: () => boolean;
    onconnect: () => boolean;
};

export type LivePlayerHandlers = {
    /** Fired on the first (and any later) frame, e.g. after a client-side reconnect. */
    onPlaying: () => void;
    /** Fired when the element or its media pipeline gives up on the stream. */
    onError: (message: string) => void;
};

export type LivePlayerOptions = {
    /** go2rtc MSE WebSocket, built by `mseSocketUrl()`. */
    url: string;
};

export type LivePlayer = {
    /** The `<video>` the client created, once the element is attached. */
    video: () => HTMLVideoElement | null;
    setAudioEnabled: (enabled: boolean) => void;
    destroy: () => void;
};

export type LivePlayerFactory = (
    container: HTMLElement,
    options: LivePlayerOptions,
    handlers: LivePlayerHandlers,
) => LivePlayer;

let registered = false;

function defineElement(): void {
    if (registered || typeof customElements === 'undefined') {
        return;
    }

    if (!customElements.get('video-rtc')) {
        customElements.define('video-rtc', VideoRTC);
    }

    registered = true;
}

export const createGo2rtcPlayer: LivePlayerFactory = (container, options, handlers) => {
    defineElement();

    const element = document.createElement('video-rtc') as VideoRTC;

    element.mode = 'mse';
    // Audio is requested even while muted: unmuting is then a volume change, not a reconnect.
    element.media = 'video,audio';
    // The grid decides what runs; the element must not keep a stream for a detached tile.
    element.background = false;
    // Tab hidden → the grid detaches this player, which closes the socket (PBI 021). The element's
    // own `visibilitychange` listener would only pause after a timeout and would never come off on
    // unmount, so it stays off: one owner of the lifecycle, not two.
    element.visibilityCheck = false;
    element.style.display = 'block';
    element.style.width = '100%';
    element.style.height = '100%';

    container.replaceChildren(element);

    // `oninit` runs on the first connect. Calling it when the container is not in the document
    // keeps the video element (and the listeners below) available either way.
    if (!element.video) {
        element.oninit();
    }

    const video = element.video;

    if (video) {
        video.controls = false;
        video.playsInline = true;
        video.muted = true;
    }

    // WS close → reconnect with the app's capped, jittered backoff. Upstream reconnects on a fixed
    // 15 s cadence with no jitter, so four tiles that lose the same go2rtc would return in lockstep.
    const reconnectable = element as unknown as Reconnectable;
    const upstreamClose = reconnectable.onclose.bind(reconnectable);
    let reconnects = 0;
    let stopped = false;

    reconnectable.onclose = () => {
        const started = upstreamClose();

        if (!started || stopped) {
            return started;
        }

        // Upstream already scheduled its own timer; replace it with the backoff below.
        if (reconnectable.reconnectTID) {
            clearTimeout(reconnectable.reconnectTID);
            reconnectable.reconnectTID = 0;
        }

        const plan = reconnectPlan(reconnects, Date.now() - reconnectable.connectTS);

        if (!plan) {
            stopped = true;
            handlers.onError('The stream closed and could not be reconnected.');

            return started;
        }

        reconnects = plan.attempts;
        reconnectable.reconnectTID = setTimeout(() => {
            reconnectable.reconnectTID = 0;
            reconnectable.onconnect();
        }, plan.delay) as unknown as number;

        return started;
    };

    const onPlaying = () => {
        // A frame arrived: the connection works, so the next failure starts a fresh backoff.
        reconnects = 0;
        handlers.onPlaying();
    };
    const onError = () =>
        handlers.onError(video?.error?.message || 'The browser could not decode this stream.');

    video?.addEventListener('playing', onPlaying);
    video?.addEventListener('error', onError);

    // Only after the append: `src` connects immediately, and the element refuses to connect while
    // it is detached from the document.
    element.src = options.url;

    return {
        video: () => element.video,

        setAudioEnabled(enabled) {
            const current = element.video;

            if (!current) {
                return;
            }

            current.muted = !enabled;

            if (enabled) {
                void Promise.resolve(current.play()).catch(() => {
                    current.muted = true;
                });
            }
        },

        destroy() {
            stopped = true;

            if (element.reconnectTID) {
                clearTimeout(element.reconnectTID);
                element.reconnectTID = 0;
            }

            if (element.disconnectTID) {
                clearTimeout(element.disconnectTID);
                element.disconnectTID = 0;
            }

            video?.removeEventListener('playing', onPlaying);
            video?.removeEventListener('error', onError);
            element.ondisconnect();
            element.remove();
            container.replaceChildren();
        },
    };
};
