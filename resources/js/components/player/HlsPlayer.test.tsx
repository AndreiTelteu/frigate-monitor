/**
 * The player owns the hls.js lifecycle, and the lifecycle is the contract: one instance per source
 * (because `startPosition` is read only at construction), one destroy per instance, bounded
 * retries, and user media settings that survive the recreation.
 *
 * hls.js is mocked at the module boundary, so these tests never touch a manifest or a decoder.
 */

import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ErrorData = { fatal?: boolean; type: string; details: string };

const hls = vi.hoisted(() => {
    type Listener = (event: string, data: { fatal?: boolean; type: string; details: string }) => void;

    const state = {
        supported: true,
        instances: [] as MockHls[],
    };

    class MockHls {
        static Events = { ERROR: 'hlsError', MANIFEST_PARSED: 'hlsManifestParsed' };

        static ErrorTypes = {
            NETWORK_ERROR: 'networkError',
            MEDIA_ERROR: 'mediaError',
            OTHER_ERROR: 'otherError',
        };

        static ErrorDetails = {
            BUFFER_INCOMPATIBLE_CODECS_ERROR: 'bufferIncompatibleCodecsError',
            BUFFER_ADD_CODEC_ERROR: 'bufferAddCodecError',
        };

        static isSupported = () => state.supported;

        config: Record<string, unknown>;
        handlers = new Map<string, Listener[]>();
        loadSource = vi.fn();
        // A MediaSource attach reloads the element, which resets playbackRate to the default and
        // leaves muted at the element default; the player has to re-apply the user's choices.
        attachMedia = vi.fn((element: HTMLVideoElement) => {
            element.playbackRate = 1;
            element.muted = true;
        });
        startLoad = vi.fn();
        recoverMediaError = vi.fn();
        destroy = vi.fn();

        constructor(config: Record<string, unknown>) {
            this.config = config;
            state.instances.push(this);
        }

        on(event: string, handler: Listener) {
            const listeners = this.handlers.get(event) ?? [];
            listeners.push(handler);
            this.handlers.set(event, listeners);
        }

        emit(event: string, data: { fatal?: boolean; type: string; details: string }) {
            for (const listener of this.handlers.get(event) ?? []) {
                listener(event, data);
            }
        }
    }

    return { state, MockHls };
});

vi.mock('hls.js', () => ({ default: hls.MockHls }));

import HlsPlayer from './HlsPlayer';

const ERROR = hls.MockHls.Events.ERROR;
const MANIFEST_PARSED = hls.MockHls.Events.MANIFEST_PARSED;

const instances = () => hls.state.instances;

const fatal = (instance: InstanceType<typeof hls.MockHls>, data: ErrorData) =>
    instance.emit(ERROR, { fatal: true, ...data });

const settle = () => Promise.resolve();

const videoElement = () => {
    const video = document.querySelector('video');

    if (!video) {
        throw new Error('the player did not render a <video>');
    }

    return video;
};

beforeEach(() => {
    hls.state.supported = true;
    hls.state.instances.length = 0;

    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
    // The media spies stay installed for the whole file: the library's cleanup runs after these
    // hooks, and a restored jsdom `pause()`/`load()` would only log "not implemented".
    vi.useRealTimers();
});

describe('HlsPlayer', () => {
    it('constructs hls.js with the VOD config and starts at the requested position', () => {
        render(
            () => (
                <HlsPlayer src="https://nvr.test/frigate/vod/event/1/master.m3u8" startAt={42.5} />
            ),
        );

        expect(instances()).toHaveLength(1);
        const instance = instances()[0];

        expect(instance.config).toEqual({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 90,
            maxBufferLength: 10,
            maxBufferSize: 20_000_000,
            startPosition: 42.5,
            abrEwmaDefaultEstimate: 5_000_000,
        });
        expect(instance.loadSource).toHaveBeenCalledWith(
            'https://nvr.test/frigate/vod/event/1/master.m3u8',
        );
        expect(instance.attachMedia).toHaveBeenCalledWith(videoElement());
    });

    it('builds a new instance on a source change instead of seeking the old one', async () => {
        const [src, setSrc] = createSignal('https://nvr.test/one.m3u8');
        render(() => <HlsPlayer src={src()} startAt={7} />);

        const first = instances()[0];

        setSrc('https://nvr.test/two.m3u8');
        await settle();

        expect(first.destroy).toHaveBeenCalledTimes(1);
        expect(instances()).toHaveLength(2);
        expect(instances()[1].loadSource).toHaveBeenCalledWith('https://nvr.test/two.m3u8');
        expect(instances()[1].config.startPosition).toBe(7);
    });

    it('builds a new instance when only the start position changes', async () => {
        const [startAt, setStartAt] = createSignal(3);
        render(() => <HlsPlayer src="https://nvr.test/one.m3u8" startAt={startAt()} />);

        const first = instances()[0];

        setStartAt(90);
        await settle();

        expect(first.destroy).toHaveBeenCalledTimes(1);
        expect(instances()).toHaveLength(2);
        expect(instances()[1].config.startPosition).toBe(90);
    });

    it('destroys the instance on unmount', async () => {
        const { unmount } = render(() => <HlsPlayer src="https://nvr.test/one.m3u8" />);
        const instance = instances()[0];

        unmount();
        await settle();

        expect(instance.destroy).toHaveBeenCalledTimes(1);
    });

    it('keeps playbackRate and muted across the instance recreation', async () => {
        const [src, setSrc] = createSignal('https://nvr.test/one.m3u8');
        render(() => <HlsPlayer src={src()} startAt={0} />);

        const video = videoElement();

        fireEvent.change(screen.getByLabelText('Speed'), { target: { value: '2' } });
        fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
        await settle();

        expect(video.playbackRate).toBe(2);
        expect(video.muted).toBe(false);

        setSrc('https://nvr.test/two.m3u8');
        await settle();

        expect(instances()).toHaveLength(2);
        expect(video.playbackRate).toBe(2);
        expect(video.muted).toBe(false);
    });

    it('accepts a controlled rate and mute and reports every change', async () => {
        const [rate, setRate] = createSignal(1);
        const [muted, setMuted] = createSignal(true);

        render(
            () => (
                <HlsPlayer
                    src="https://nvr.test/one.m3u8"
                    rate={rate()}
                    onRateChange={setRate}
                    muted={muted()}
                    onMutedChange={setMuted}
                />
            ),
        );

        const video = videoElement();

        setRate(4);
        await settle();

        expect(video.playbackRate).toBe(4);

        fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
        await settle();

        expect(muted()).toBe(false);
        expect(video.muted).toBe(false);

        fireEvent.change(screen.getByLabelText('Speed'), { target: { value: '0.5' } });
        await settle();

        expect(rate()).toBe(0.5);
        expect(video.playbackRate).toBe(0.5);
    });

    it('re-applies the chosen speed and mute when the manifest parser resets them', async () => {
        const [rate, setRate] = createSignal(1);
        const [muted, setMuted] = createSignal(true);

        render(
            () => (
                <HlsPlayer
                    src="https://nvr.test/one.m3u8"
                    rate={rate()}
                    onRateChange={setRate}
                    muted={muted()}
                    onMutedChange={setMuted}
                />
            ),
        );

        const video = videoElement();
        const instance = instances()[0];

        // A stored preference is read before the media element has any data.
        setRate(2);
        setMuted(false);
        await settle();

        expect(video.playbackRate).toBe(2);
        expect(video.muted).toBe(false);

        // The MediaSource attach resets both; MANIFEST_PARSED must restore the user's choice.
        video.playbackRate = 1;
        video.muted = true;
        instance.emit(hls.MockHls.Events.MANIFEST_PARSED, { type: '', details: '' });
        await settle();

        expect(video.playbackRate).toBe(2);
        expect(video.muted).toBe(false);
    });

    it('retries a network error with backoff, at most twice', async () => {
        vi.useFakeTimers();
        render(() => <HlsPlayer src="https://nvr.test/one.m3u8" />);

        const instance = instances()[0];
        const networkError: ErrorData = { type: 'networkError', details: 'fragLoadError' };

        fatal(instance, networkError);
        await settle();
        expect(instance.startLoad).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(500);
        expect(instance.startLoad).toHaveBeenCalledTimes(1);

        fatal(instance, networkError);
        await vi.advanceTimersByTimeAsync(999);
        expect(instance.startLoad).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(instance.startLoad).toHaveBeenCalledTimes(2);

        fatal(instance, networkError);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(instance.startLoad).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('status').textContent).toContain('Recording unavailable');
    });

    it('recovers a media error once and then surfaces it', async () => {
        render(() => <HlsPlayer src="https://nvr.test/one.m3u8" />);

        const instance = instances()[0];
        const mediaError: ErrorData = { type: 'mediaError', details: 'bufferAppendError' };

        fatal(instance, mediaError);
        await settle();

        expect(instance.recoverMediaError).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Playback failed')).toBeNull();

        fatal(instance, mediaError);
        await settle();

        expect(instance.recoverMediaError).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('status').textContent).toContain('Playback failed');
    });

    it('does not retry an incompatible codec error and offers a working reload', async () => {
        render(() => <HlsPlayer src="https://nvr.test/one.m3u8" />);

        const first = instances()[0];

        fatal(first, {
            type: 'mediaError',
            details: hls.MockHls.ErrorDetails.BUFFER_INCOMPATIBLE_CODECS_ERROR,
        });
        await settle();

        expect(first.recoverMediaError).not.toHaveBeenCalled();
        expect(first.startLoad).not.toHaveBeenCalled();
        expect(screen.getByRole('status').textContent).toContain('Unsupported video codec');

        fireEvent.click(screen.getByRole('button', { name: 'Reload player' }));
        await settle();

        expect(first.destroy).toHaveBeenCalledTimes(1);
        expect(instances()).toHaveLength(2);
        expect(screen.queryByText('Unsupported video codec')).toBeNull();
    });

    it('uses native HLS when hls.js is not supported, never a progressive clip', async () => {
        hls.state.supported = false;

        render(() => <HlsPlayer src="https://nvr.test/native.m3u8" startAt={12} />);

        expect(instances()).toHaveLength(0);

        const video = videoElement();

        expect(video.getAttribute('src')).toBe('https://nvr.test/native.m3u8');
        expect(video.hasAttribute('controls')).toBe(false);
        expect(video.getAttribute('src')).not.toContain('clip.mp4');
    });

    it('reports readiness on the parsed manifest and clears the spinner on the first frame', async () => {
        const onReady = vi.fn();

        render(
            () => (
                <HlsPlayer
                    src="https://nvr.test/one.m3u8"
                    poster="/frigate/api/events/1/snapshot.jpg"
                    onReady={onReady}
                />
            ),
        );

        const video = videoElement();
        const instance = instances()[0];

        expect(video.getAttribute('poster')).toBe('/frigate/api/events/1/snapshot.jpg');
        expect(screen.getByRole('status').textContent).toContain('Loading recording');

        instance.emit(MANIFEST_PARSED, { type: '', details: '' });
        await settle();

        expect(onReady).toHaveBeenCalledWith(video, instance);

        fireEvent(video, new Event('loadeddata'));
        await settle();

        expect(document.querySelector('[data-player-loading]')).toBeNull();
        expect(screen.getByRole('status').textContent).toBe('Paused');
    });

    it('names its controls and the shortcuts the surface accepts', () => {
        render(() => <HlsPlayer src="https://nvr.test/one.m3u8" />);

        const surface = document.querySelector('[data-player-surface]') as HTMLElement;

        expect(surface.getAttribute('role')).toBe('group');
        expect(surface.getAttribute('aria-label')).toBe('Recording player');
        expect(surface.getAttribute('tabindex')).toBe('0');
        expect(surface.getAttribute('aria-keyshortcuts')).toContain('Space');
        expect(surface.getAttribute('aria-keyshortcuts')).toContain('Shift+ArrowLeft');

        // Icon-only controls carry the action, not a glyph; the mute label flips with the state.
        expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeTruthy();
        expect(screen.getByLabelText('Speed')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));

        expect(screen.getByRole('button', { name: 'Mute' })).toBeTruthy();
    });

    it('announces play, pause and the playback speed politely', async () => {
        const [rate, setRate] = createSignal(1);

        render(
            () => (
                <HlsPlayer
                    src="https://nvr.test/one.m3u8"
                    rate={rate()}
                    onRateChange={setRate}
                />
            ),
        );

        const video = videoElement();

        expect(screen.getByRole('status').textContent).toContain('Loading recording');

        fireEvent(video, new Event('loadeddata'));
        await settle();

        expect(screen.getByRole('status').textContent).toBe('Paused');

        fireEvent(video, new Event('playing'));
        await settle();

        expect(screen.getByRole('status').textContent).toBe('Playing at 1× speed');

        setRate(2);
        await settle();

        expect(screen.getByRole('status').textContent).toBe('Playing at 2× speed');

        fireEvent(video, new Event('pause'));
        await settle();

        expect(screen.getByRole('status').textContent).toBe('Paused');
    });
});
