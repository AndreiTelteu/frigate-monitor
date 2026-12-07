/**
 * The scrubber's DOM contract: the playhead is read from `requestAnimationFrame`, a drag is
 * debounced into one request per pause, a superseded request is aborted, and a click seeks through
 * the manifest.
 *
 * `fetch`, the object-URL factory, the pointer-capture calls and rAF are all stubbed here, so the
 * tests never touch a real frame or a real NVR request.
 */

import { render, screen } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TimelineClip } from '../../lib/vod';
import Scrubber from './Scrubber';

const CLIPS: TimelineClip[] = [{ start_time: 1_000, end_time: 1_100, duration: 100_000 }];

// 1000–1020 and 1080–1100: a 60 s hole in the middle, so the deltas and the fallback are testable.
const MARKERS = [
    { id: 'a', start_time: 1_000, end_time: 1_020 },
    { id: 'b', start_time: 1_080, end_time: 1_100 },
];

const RECT = { left: 0, top: 0, width: 200, height: 24, right: 200, bottom: 24 };

function pointer(type: string, clientX: number): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });

    Object.assign(event, { clientX, pointerId: 1, pointerType: 'mouse', button: 0 });

    return event;
}

let video: { currentTime: number };
let frames: FrameRequestCallback[];
let calls: Array<{ url: string; signal: AbortSignal | undefined }>;
let respond: (call: { url: string }) => Promise<unknown>;

/** Runs one animation frame; the component re-registers itself for the next one. */
function tick() {
    const pending = frames;
    frames = [];

    for (const frame of pending) {
        frame(0);
    }
}

function ok() {
    return Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['frame']) });
}

function mount() {
    render(() => (
        <Scrubber video={video as unknown as HTMLVideoElement} clips={CLIPS} camera="curte" markers={MARKERS} />
    ));

    const slider = screen.getByRole('slider');

    slider.getBoundingClientRect = () => RECT as DOMRect;

    return slider;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

    video = { currentTime: 0 };
    frames = [];
    calls = [];
    respond = ok;
    objectUrls = 0;

    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.push(callback);

        return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);

    vi.stubGlobal(
        'fetch',
        (url: unknown, init?: RequestInit) =>
            new Promise((resolve, reject) => {
                const call = { url: String(url), signal: init?.signal ?? undefined };

                calls.push(call);

                init?.signal?.addEventListener('abort', () => {
                    const error = new Error('aborted');
                    error.name = 'AbortError';
                    reject(error);
                });

                void respond(call).then(resolve, reject);
            }),
    );

    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
    HTMLElement.prototype.releasePointerCapture = vi.fn();
});

let objectUrls = 0;

beforeEach(() => {
    URL.createObjectURL = vi.fn(() => {
        objectUrls += 1;

        return `blob:frame-${objectUrls}`;
    });
    URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('Scrubber', () => {
    it('reads the position from requestAnimationFrame, not from timeupdate', () => {
        const slider = mount();

        expect(slider.getAttribute('aria-valuenow')).toBe('0');

        video.currentTime = 30;
        tick();

        expect(slider.getAttribute('aria-valuenow')).toBe('30');

        const progress = document.querySelector('[data-scrubber-progress]') as HTMLElement;
        expect(progress.style.width).toBe('30%');

        video.currentTime = 62.5;
        tick();

        expect(slider.getAttribute('aria-valuenow')).toBe('63');
    });

    it('seeks exactly where the pointer lands, through the manifest', () => {
        const slider = mount();

        slider.dispatchEvent(pointer('pointerdown', 100));
        expect(video.currentTime).toBe(50);

        slider.dispatchEvent(pointer('pointermove', 150));
        slider.dispatchEvent(pointer('pointerup', 150));

        expect(video.currentTime).toBe(75);
    });

    it('debounces a drag into one request per pause', async () => {
        const slider = mount();

        slider.dispatchEvent(pointer('pointerdown', 50));
        slider.dispatchEvent(pointer('pointermove', 100));
        slider.dispatchEvent(pointer('pointermove', 150));

        await vi.advanceTimersByTimeAsync(119);
        expect(calls).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);

        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe('/frigate/api/curte/recordings/1075/snapshot.jpg?height=160');

        await vi.advanceTimersByTimeAsync(0);

        const image = document.querySelector('[data-scrubber-preview] img') as HTMLImageElement;

        expect(image.getAttribute('src')).toBe('blob:frame-1');
    });

    it('asks for nothing while the pointer is idle', async () => {
        mount();

        await vi.advanceTimersByTimeAsync(1_500);

        expect(calls).toHaveLength(0);
    });

    it('aborts the frame the pointer has already left', async () => {
        const slider = mount();

        respond = () => new Promise(() => undefined);

        slider.dispatchEvent(pointer('pointerdown', 50));
        await vi.advanceTimersByTimeAsync(120);

        expect(calls).toHaveLength(1);
        expect(calls[0].signal?.aborted).toBe(false);

        slider.dispatchEvent(pointer('pointermove', 150));
        await vi.advanceTimersByTimeAsync(120);

        expect(calls[0].signal?.aborted).toBe(true);
        expect(calls).toHaveLength(2);
        expect(calls[1].url).toBe('/frigate/api/curte/recordings/1075/snapshot.jpg?height=160');
    });

    it('falls back to the nearest event thumbnail when the frame has expired', async () => {
        respond = () =>
            Promise.resolve({ ok: false, status: 404, blob: async () => new Blob(['gone']) });

        const slider = mount();

        slider.dispatchEvent(pointer('pointerdown', 100));
        await vi.advanceTimersByTimeAsync(120);
        await vi.advanceTimersByTimeAsync(0);

        const image = document.querySelector('[data-scrubber-preview] img') as HTMLImageElement;

        // 1050 is 30 s from either event, and the earlier one wins the tie.
        expect(image.getAttribute('src')).toBe('/frigate/api/events/a/thumbnail.webp');
        expect(image.getAttribute('data-thumbnail-fallback')).toBe('true');
    });

    it('shows the clock and the delta pair while dragging', () => {
        const slider = mount();

        slider.dispatchEvent(pointer('pointerdown', 100));

        const preview = document.querySelector('[data-scrubber-preview]') as HTMLElement;
        const text = preview.textContent ?? '';

        expect(text).toMatch(/\d{2}:\d{2}:\d{2}/);
        expect(text).toContain('\u221230 s / +30 s');
    });

    it('hides the preview once the drag ends', () => {
        const slider = mount();

        slider.dispatchEvent(pointer('pointerdown', 100));
        expect(document.querySelector('[data-scrubber-preview]')).not.toBeNull();

        slider.dispatchEvent(pointer('pointerup', 100));
        expect(document.querySelector('[data-scrubber-preview]')).toBeNull();
    });

    it('steps the playhead with the keyboard', () => {
        const slider = mount();

        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(video.currentTime).toBe(1);

        slider.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
        );
        expect(video.currentTime).toBe(11);

        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        expect(video.currentTime).toBe(100);

        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        expect(video.currentTime).toBe(0);
    });

    it('exposes itself as a horizontal slider with a spoken position', () => {
        const slider = mount();

        expect(slider.getAttribute('aria-label')).toBe('Recording position');
        expect(slider.getAttribute('aria-orientation')).toBe('horizontal');
        expect(slider.getAttribute('aria-valuemin')).toBe('0');
        expect(slider.getAttribute('aria-valuemax')).toBe('100');
        expect(slider.getAttribute('aria-valuenow')).toBe('0');
        expect(slider.getAttribute('aria-valuetext')).toMatch(
            /^\d{2}:\d{2}:\d{2} of \d{2}:\d{2}:\d{2}$/,
        );
        expect(slider.getAttribute('aria-keyshortcuts')).toContain('ArrowLeft');
        expect(slider.getAttribute('aria-disabled')).toBeNull();
        expect(slider.getAttribute('tabindex')).toBe('0');
    });

    it('leaves the tab order when there is nothing to seek', () => {
        render(() => <Scrubber video={undefined} clips={CLIPS} camera="curte" markers={MARKERS} />);

        const slider = screen.getByRole('slider');

        expect(slider.getAttribute('aria-disabled')).toBe('true');
        expect(slider.getAttribute('tabindex')).toBe('-1');
    });

    it('prefetches ten seconds either side of the playhead in idle', async () => {
        video.currentTime = 30;
        mount();

        await vi.advanceTimersByTimeAsync(2_000);
        // jsdom has no requestIdleCallback, so the idle work runs after its own timeout.
        await vi.advanceTimersByTimeAsync(1_000);

        const urls = calls.map((call) => call.url);

        expect(urls).toContain('/frigate/api/curte/recordings/1020/snapshot.jpg?height=160');
        expect(urls).toContain('/frigate/api/curte/recordings/1040/snapshot.jpg?height=160');
    });
});
