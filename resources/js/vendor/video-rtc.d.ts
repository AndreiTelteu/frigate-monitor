/**
 * Minimal declarations for the vendored go2rtc `video-rtc.js` (v1.6.0, MIT).
 *
 * Only the surface the Live adapter touches is typed; the rest of the element keeps its upstream
 * shape (public fields and methods without underscores). If video-rtc.js is replaced, update this
 * file and `resources/js/pages/Live/player.ts` together — those are the only two places that know
 * the client is a custom element.
 */
export class VideoRTC extends HTMLElement {
    /** Comma-separated modes, e.g. `'webrtc,mse,hls,mjpeg'`. */
    mode: string;
    /** Requested medias, e.g. `'video,audio'`. */
    media: string;
    /** Keep streaming while the element is detached. */
    background: boolean;
    /** Visibility fraction (0..1) that keeps the stream running; 0 disables the observer. */
    visibilityThreshold: number;
    /** Close while the tab is hidden and reconnect on return. */
    visibilityCheck: boolean;
    /** `CONNECTING`, `OPEN` or `CLOSED`. */
    wsState: number;
    /** `CONNECTING`, `OPEN` or `CLOSED`. */
    pcState: number;
    /** The `<video>` the element creates on first connect. */
    video: HTMLVideoElement | null;
    /** Epoch milliseconds of the last connect attempt. */
    connectTS: number;
    /** Pending reconnect timer; the adapter clears it before removing the element. */
    reconnectTID: number;
    /** Pending deferred-disconnect timer. */
    disconnectTID: number;
    /** Codecs negotiated by MSE, as reported by the server. */
    mseCodecs: string;

    /** Sets the WebSocket URL; a leading `/` is resolved against `location.origin`. */
    set src(value: string | URL);

    play(): void;
    /** Creates the inner `<video>`; also called automatically on the first connect. */
    oninit(): void;
    onconnect(): boolean;
    ondisconnect(): void;
}
