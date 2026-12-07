/**
 * The only module that knows the MSE client is go2rtc's `<video-rtc>` custom element.
 *
 * The rest of the Live view talks to [`LivePlayer`]: mount into a container, mute/unmute, destroy.
 * A newer `video-rtc.js`, or a different MSE client, is therefore a change in this file and its
 * declaration — never in the page, the hook or the tests.
 */

import { VideoRTC } from '../../vendor/video-rtc.js';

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
    // Tab hidden → close after a few seconds; tab visible → reconnect. Required by §6.5.
    element.visibilityCheck = true;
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

    const onPlaying = () => handlers.onPlaying();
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
