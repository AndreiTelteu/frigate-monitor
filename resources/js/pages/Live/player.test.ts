/**
 * The socket lifecycle the adapter adds on top of the vendored `<video-rtc>` element.
 *
 * A fake element stands in for go2rtc's: it only exposes the prototyped hooks the adapter wraps
 * (`onclose`/`onconnect`/`ondisconnect`) and counts them, so these tests assert the reconnect
 * policy itself — jittered, capped, and bounded — without a server or a real MediaSource.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createGo2rtcPlayer } from './player';

class FakeVideoRTC extends HTMLElement {
    static instances: FakeVideoRTC[] = [];

    mode = '';
    media = '';
    background = false;
    visibilityCheck = true;
    visibilityThreshold = 0;
    video: HTMLVideoElement | null = null;
    connectTS = 0;
    reconnectTID = 0;
    disconnectTID = 0;
    connects = 0;
    disconnects = 0;
    private url = '';

    constructor() {
        super();
        FakeVideoRTC.instances.push(this);
    }

    get src(): string {
        return this.url;
    }

    set src(value: string | URL) {
        this.url = String(value);
        this.onconnect();
    }

    oninit() {
        this.video = document.createElement('video');
        this.appendChild(this.video);
    }

    onconnect() {
        this.connects += 1;

        return true;
    }

    ondisconnect() {
        this.disconnects += 1;
    }

    // Fields, not methods: `HTMLElement` already declares `onopen`/`onclose` as handler properties.
    onopen = () => {};

    onclose = () => {
        // The real element schedules a fixed 15 s retry here; the adapter must replace it.
        return true;
    };
}

beforeEach(() => {
    FakeVideoRTC.instances = [];
    vi.useFakeTimers();

    if (!customElements.get('video-rtc')) {
        customElements.define('video-rtc', FakeVideoRTC);
    }
});

afterEach(() => {
    vi.useRealTimers();
});

function mount(url = '/frigate/live/mse/api/ws?src=curte') {
    const container = document.createElement('div');
    const errors: string[] = [];
    const played = vi.fn();

    const player = createGo2rtcPlayer(
        container,
        { url },
        { onPlaying: played, onError: (message) => errors.push(message) },
    );

    const element = FakeVideoRTC.instances[FakeVideoRTC.instances.length - 1];

    if (!element) {
        throw new Error('the adapter did not create a video-rtc element');
    }

    // jsdom's media element does not implement play(); unmuting calls it.
    if (element.video) {
        element.video.play = () => Promise.resolve();
    }

    return { container, player, element, errors, played };
}

/** A close that follows a connection which lived less than the "stable" threshold. */
function flap(element: FakeVideoRTC) {
    element.connectTS = Date.now();
    element.onclose();
}

describe('createGo2rtcPlayer', () => {
    it('leaves visibility and viewport ownership to the grid', () => {
        const { element } = mount();

        expect(element.src).toBe('/frigate/live/mse/api/ws?src=curte');
        expect(element.visibilityCheck).toBe(false);
        expect(element.background).toBe(false);
        expect(element.connects).toBe(1);
    });

    it('reconnects a closed socket after a jittered delay', () => {
        const { element } = mount();

        flap(element);

        // The first attempt is 1 s ± 20 %, so nothing happens immediately…
        vi.advanceTimersByTime(700);
        expect(element.connects).toBe(1);

        // …and the retry lands inside the jitter band.
        vi.advanceTimersByTime(500);
        expect(element.connects).toBe(2);
    });

    it('escalates the delay and gives up after five reconnects', () => {
        const { element, errors } = mount();

        for (let attempt = 0; attempt < 5; attempt += 1) {
            flap(element);
            vi.advanceTimersByTime(30_000);
        }

        expect(element.connects).toBe(6);
        expect(errors).toHaveLength(0);

        flap(element);

        expect(errors).toEqual(['The stream closed and could not be reconnected.']);

        vi.advanceTimersByTime(120_000);
        expect(element.connects).toBe(6);
    });

    it('starts the backoff over after a connection that stayed up', () => {
        const { element, errors } = mount();

        for (let attempt = 0; attempt < 5; attempt += 1) {
            flap(element);
            vi.advanceTimersByTime(30_000);
        }

        expect(element.connects).toBe(6);

        // A drop after ten seconds of playback is a blip, not a failing camera.
        element.connectTS = Date.now() - 20_000;
        element.onclose();
        vi.advanceTimersByTime(1_200);

        expect(element.connects).toBe(7);
        expect(errors).toHaveLength(0);
    });

    it('resets the budget when a frame plays', () => {
        const { element, played } = mount();

        flap(element);
        vi.advanceTimersByTime(1_200);

        flap(element);
        vi.advanceTimersByTime(2_400);

        expect(element.connects).toBe(3);

        element.video?.dispatchEvent(new Event('playing'));
        expect(played).toHaveBeenCalledTimes(1);

        flap(element);
        vi.advanceTimersByTime(1_200);

        expect(element.connects).toBe(4);
    });

    it('cancels a pending reconnect when the player is destroyed', () => {
        const { container, player, element } = mount();

        flap(element);
        player.destroy();

        vi.advanceTimersByTime(120_000);

        expect(element.connects).toBe(1);
        expect(element.disconnects).toBe(1);
        expect(element.isConnected).toBe(false);
        expect(container.childElementCount).toBe(0);
    });

    it('mutes and unmutes without rebuilding the connection', () => {
        const { element, player } = mount();
        const video = element.video;

        player.setAudioEnabled(true);
        expect(video?.muted).toBe(false);

        player.setAudioEnabled(false);
        expect(video?.muted).toBe(true);
        expect(element.connects).toBe(1);
    });
});
