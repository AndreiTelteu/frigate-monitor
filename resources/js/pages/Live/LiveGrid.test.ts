/**
 * The grid's contract with the MSE client, with a fake client standing in for go2rtc.
 *
 * These tests never open a WebSocket: the factory is injected, so what is asserted is the lifecycle
 * — one player per active tile, destroy on unmount, eviction or a hidden tab, no player for an
 * invisible tile, a single audio lane, a codec refusal that never reaches the network, and the
 * retry that brings a failed tile back.
 *
 * The file is `.ts` on purpose: `@inertiajs/vite` globs `pages/**\/*.tsx` as pages, and a test
 * component must not end up in the production bundle.
 */

import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createComponent } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIVE_LAYOUT_STORAGE_KEY } from '../../lib/live';

import LiveGrid, { type LivePageProps } from './LiveGrid';
import type { LivePlayer, LivePlayerFactory, LivePlayerHandlers } from './player';

type FakePlayer = LivePlayer & {
    url: string;
    muted: boolean;
    destroyed: boolean;
    container: HTMLElement;
    handlers: LivePlayerHandlers;
};

function fakePlayers() {
    const players: FakePlayer[] = [];

    const factory: LivePlayerFactory = (container, options, handlers) => {
        const video = document.createElement('video');
        container.append(video);

        const player: FakePlayer = {
            container,
            url: options.url,
            muted: true,
            destroyed: false,
            handlers,
            video: () => video,
            setAudioEnabled(enabled) {
                player.muted = !enabled;
            },
            destroy() {
                player.destroyed = true;
                video.remove();
            },
        };

        players.push(player);

        return player;
    };

    return { players, factory };
}

class StubObserver {
    static instances: StubObserver[] = [];

    static emitAll(visibility: (camera: string | undefined) => boolean | number) {
        for (const observer of StubObserver.instances) {
            observer.emit(visibility);
        }
    }

    readonly targets: Element[] = [];

    constructor(private readonly callback: IntersectionObserverCallback) {
        StubObserver.instances.push(this);
    }

    observe(target: Element) {
        this.targets.push(target);
    }

    unobserve() {}

    disconnect() {
        this.targets.length = 0;
    }

    takeRecords(): IntersectionObserverEntry[] {
        return [];
    }

    emit(visibility: (camera: string | undefined) => boolean | number) {
        const entries = this.targets.map((target) => {
            const value = visibility((target as HTMLElement).dataset.camera);
            const ratio = typeof value === 'number' ? value : value ? 1 : 0;

            return {
                target,
                isIntersecting: ratio > 0,
                intersectionRatio: ratio,
                time: 0,
            } as IntersectionObserverEntry;
        });

        this.callback(entries, this as unknown as IntersectionObserver);
    }
}

/** `document.hidden` is read-only in jsdom, so the test owns the two properties it reads. */
function setTabHidden(hidden: boolean) {
    Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (hidden ? 'hidden' : 'visible'),
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event('visibilitychange'));
}

function restoreTabVisibility() {
    delete (document as unknown as { hidden?: boolean }).hidden;
    delete (document as unknown as { visibilityState?: string }).visibilityState;
}

const originalObserver = globalThis.IntersectionObserver;

beforeEach(() => {
    StubObserver.instances = [];
    globalThis.IntersectionObserver = StubObserver as unknown as typeof IntersectionObserver;
    window.localStorage.clear();
    restoreTabVisibility();
});

afterEach(() => {
    globalThis.IntersectionObserver = originalObserver;
    restoreTabVisibility();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function props(overrides: Partial<LivePageProps> = {}): LivePageProps {
    return {
        cameras: [
            { name: 'curte', friendlyName: 'Curte' },
            { name: 'garden', friendlyName: null },
        ],
        streams: {
            curte: { main: 'curte', sub: null },
            garden: { main: 'garden', sub: 'garden_sub' },
        },
        codecs: {
            curte: { video: ['h264'], audio: [], h265: false },
            garden: { video: ['h264'], audio: [], h265: false },
            garden_sub: { video: ['h264'], audio: [], h265: false },
        },
        layout: '2x2',
        latencyMode: 'mse',
        go2rtcStatus: { ok: true, message: null },
        ...overrides,
    };
}

const settle = () => Promise.resolve();

function mount(overrides: Partial<LivePageProps> = {}) {
    const { players, factory } = fakePlayers();
    const view = render(() =>
        createComponent(LiveGrid, { ...props(), createPlayer: factory, ...overrides }),
    );

    return { ...view, players };
}

describe('LiveGrid', () => {
    it('waits for the visibility signal before opening any stream', async () => {
        const { players } = mount();

        await settle();

        expect(players).toHaveLength(0);
        expect(StubObserver.instances).toHaveLength(2);
    });

    it('attaches one player per visible tile and detaches both on unmount', async () => {
        const { players, unmount } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        expect(players.map((player) => player.url)).toEqual([
            '/frigate/live/mse/api/ws?src=curte',
            '/frigate/live/mse/api/ws?src=garden',
        ]);
        expect(players.every((player) => player.destroyed === false)).toBe(true);

        unmount();
        await settle();

        expect(players.every((player) => player.destroyed)).toBe(true);
    });

    it('does not connect a tile the observer reports as invisible', async () => {
        const { players } = mount();

        StubObserver.emitAll((camera) => camera === 'curte');
        await settle();

        expect(players.map((player) => player.url)).toEqual(['/frigate/live/mse/api/ws?src=curte']);
        expect(screen.getByText('Scroll into view to start')).toBeTruthy();
    });

    it('keeps four streams and queues the older tiles', async () => {
        const names = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
        const { players } = mount({
            cameras: names.map((name) => ({ name, friendlyName: null })),
            streams: Object.fromEntries(names.map((name) => [name, { main: name, sub: null }])),
            codecs: {},
        });

        StubObserver.emitAll(() => true);
        await settle();

        expect(players.map((player) => player.url)).toEqual([
            '/frigate/live/mse/api/ws?src=c3',
            '/frigate/live/mse/api/ws?src=c4',
            '/frigate/live/mse/api/ws?src=c5',
            '/frigate/live/mse/api/ws?src=c6',
        ]);
        expect(screen.getAllByText(/Queued —/)).toHaveLength(2);

        // c6 scrolls away: its stream is freed and the next queued camera takes the slot.
        StubObserver.emitAll((camera) => camera !== 'c6');
        await settle();

        expect(players.map((player) => player.url)).toEqual([
            '/frigate/live/mse/api/ws?src=c3',
            '/frigate/live/mse/api/ws?src=c4',
            '/frigate/live/mse/api/ws?src=c5',
            '/frigate/live/mse/api/ws?src=c6',
            '/frigate/live/mse/api/ws?src=c2',
        ]);
        expect(players[3].destroyed).toBe(true);
        expect(players[4].destroyed).toBe(false);
    });

    it('moves the single audio lane instead of unmuting two tiles', async () => {
        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        fireEvent.click(screen.getByRole('button', { name: 'Unmute Curte' }));
        await settle();

        expect(players[0].muted).toBe(false);
        expect(players[1].muted).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: 'Unmute garden' }));
        await settle();

        expect(players[0].muted).toBe(true);
        expect(players[1].muted).toBe(false);
        // The label describes the next action, so an unmuted tile offers "Mute <camera>".
        expect(screen.getByRole('button', { name: 'Mute garden' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Unmute garden' })).toBeNull();
    });

    it('reconnects to the sub-stream when the variant changes', async () => {
        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        fireEvent.change(screen.getByLabelText('Stream for garden'), { target: { value: 'sub' } });
        await settle();

        expect(players).toHaveLength(3);
        expect(players[1].destroyed).toBe(true);
        expect(players[2].url).toBe('/frigate/live/mse/api/ws?src=garden_sub');
    });

    it('refuses an H.265 stream with an explanation and the snapshot fallback', async () => {
        const { players } = mount({
            codecs: {
                curte: { video: ['h265'], audio: [], h265: true },
                garden: { video: ['h264'], audio: [], h265: false },
            },
        });

        StubObserver.emitAll(() => true);
        await settle();

        expect(players.map((player) => player.url)).toEqual([
            '/frigate/live/mse/api/ws?src=garden',
        ]);
        expect(screen.getByText('This stream is H.265')).toBeTruthy();
        // The explanation is announced as a status, politely, and not as an interrupting alert.
        expect(
            screen.getByText('This stream is H.265').closest('[role="status"]'),
        ).toBeTruthy();
        expect(document.querySelector('[role="alert"]')).toBeNull();
        expect(document.querySelector('img')?.getAttribute('src')).toMatch(
            /^\/frigate\/api\/curte\/latest\.webp\?height=360&ts=\d+$/,
        );
    });

    it('keeps the other tiles running when one stream fails', async () => {
        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        players[1].handlers.onError('go2rtc closed the socket');

        await settle();

        expect(players[0].destroyed).toBe(false);
        expect(players[1].destroyed).toBe(false);

        const failure = screen.getByText('go2rtc closed the socket');

        expect(failure.closest('[role="status"]')).toBeTruthy();
        expect(screen.getByText(/Retrying automatically/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Retry now' })).toBeTruthy();
    });

    it('persists the grid choice', async () => {
        mount();

        fireEvent.click(screen.getByRole('button', { name: '3×3' }));
        await settle();

        expect(window.localStorage.getItem(LIVE_LAYOUT_STORAGE_KEY)).toBe('3x3');
        expect(
            screen.getByRole('button', { name: '3×3' }).getAttribute('aria-pressed'),
        ).toBe('true');
        expect(
            screen.getByRole('button', { name: '2×2' }).getAttribute('aria-pressed'),
        ).toBe('false');
    });

    it('queues the least visible tile instead of the one that arrived first', async () => {
        const names = ['c1', 'c2', 'c3', 'c4', 'c5'];
        const { players } = mount({
            cameras: names.map((name) => ({ name, friendlyName: null })),
            streams: Object.fromEntries(names.map((name) => [name, { main: name, sub: null }])),
            codecs: {},
        });

        StubObserver.emitAll((camera) => (camera === 'c5' ? 0.05 : 1));
        await settle();

        expect(players.map((player) => player.url)).toEqual([
            '/frigate/live/mse/api/ws?src=c1',
            '/frigate/live/mse/api/ws?src=c2',
            '/frigate/live/mse/api/ws?src=c3',
            '/frigate/live/mse/api/ws?src=c4',
        ]);
        expect(screen.getAllByText(/Queued —/)).toHaveLength(1);
    });

    it('stops every stream while the tab is hidden and restarts the visible ones', async () => {
        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        expect(players).toHaveLength(2);

        setTabHidden(true);
        await settle();

        // A hidden tab detaches the players — the socket is closed, not paused.
        expect(players.every((player) => player.destroyed)).toBe(true);
        expect(players).toHaveLength(2);
        expect(screen.getAllByText(/Paused — the tab is hidden/)).toHaveLength(2);
        expect(screen.getByText(/paused while the tab is hidden/)).toBeTruthy();

        setTabHidden(false);
        await settle();

        expect(players).toHaveLength(4);
        expect(players[2].url).toBe('/frigate/live/mse/api/ws?src=curte');
        expect(players[3].url).toBe('/frigate/live/mse/api/ws?src=garden');
        expect(players[2].destroyed).toBe(false);
        expect(players[3].destroyed).toBe(false);
    });

    it('keeps the audio lane on the same camera across a hidden tab', async () => {
        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        fireEvent.click(screen.getByRole('button', { name: 'Unmute garden' }));
        await settle();

        setTabHidden(true);
        await settle();
        setTabHidden(false);
        await settle();

        // The reconnected tiles are muted by default; only the lane's owner comes back unmuted.
        expect(players[2].muted).toBe(true);
        expect(players[3].muted).toBe(false);
    });

    it('stops the snapshot fallback while the tab is hidden', async () => {
        mount({
            codecs: {
                curte: { video: ['h265'], audio: [], h265: true },
                garden: { video: ['h264'], audio: [], h265: false },
            },
        });

        StubObserver.emitAll(() => true);
        await settle();

        expect(document.querySelector('img')?.getAttribute('src')).toMatch(
            /^\/frigate\/api\/curte\/latest\.webp\?height=360&ts=\d+$/,
        );

        setTabHidden(true);
        await settle();

        expect(document.querySelector('img')).toBeNull();

        setTabHidden(false);
        await settle();

        expect(document.querySelector('img')?.getAttribute('src')).toMatch(
            /^\/frigate\/api\/curte\/latest\.webp\?height=360&ts=\d+$/,
        );
    });

    it('reconnects a failed tile after the backoff and leaves its neighbour alone', async () => {
        vi.useFakeTimers();

        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        players[0].handlers.onError('go2rtc closed the socket');
        await settle();

        expect(players).toHaveLength(2);

        vi.advanceTimersByTime(1_200);
        await settle();

        expect(players).toHaveLength(3);
        expect(players[0].destroyed).toBe(true);
        expect(players[2].url).toBe('/frigate/live/mse/api/ws?src=curte');
        expect(players[1].destroyed).toBe(false);

        // A retry that plays clears the error and the retry budget.
        players[2].handlers.onPlaying();
        await settle();

        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('removes the visibility listener when the page unmounts', async () => {
        const add = vi.spyOn(document, 'addEventListener');
        const remove = vi.spyOn(document, 'removeEventListener');

        const { unmount } = mount();
        await settle();
        unmount();

        const added = add.mock.calls.filter(([type]) => type === 'visibilitychange');
        const removed = remove.mock.calls.filter(([type]) => type === 'visibilitychange');

        expect(added).toHaveLength(1);
        expect(removed).toHaveLength(1);
    });

    it('offers the snapshot and the camera feed from the tile', async () => {
        mount();
        await settle();

        expect(
            screen
                .getByRole('link', {
                    name: 'Open the latest snapshot of Curte (opens in a new tab)',
                })
                .getAttribute('href'),
        ).toBe('/frigate/api/curte/latest.webp');
        expect(
            screen.getByRole('link', { name: 'Open the last event of Curte' }).getAttribute('href'),
        ).toBe('/events?cameras=curte');
    });

    it('names each tile and its state, and follows the state as it changes', async () => {
        const { players } = mount();

        StubObserver.emitAll(() => true);
        await settle();

        expect(screen.getByRole('group', { name: 'Curte camera, connecting' })).toBeTruthy();
        expect(screen.getByRole('group', { name: 'garden camera, connecting' })).toBeTruthy();

        players[0].handlers.onPlaying();
        await settle();

        expect(screen.getByRole('group', { name: 'Curte camera, live' })).toBeTruthy();

        players[1].handlers.onError('go2rtc closed the socket');
        await settle();

        expect(screen.getByRole('group', { name: 'garden camera, error' })).toBeTruthy();
    });

    it('describes a queued or paused tile in words a screen reader can read', async () => {
        const names = ['c1', 'c2', 'c3', 'c4', 'c5'];
        mount({
            cameras: names.map((name) => ({ name, friendlyName: null })),
            streams: Object.fromEntries(names.map((name) => [name, { main: name, sub: null }])),
            codecs: {},
        });

        StubObserver.emitAll(() => 1);
        await settle();

        expect(screen.getByRole('group', { name: 'c5 camera, connecting' })).toBeTruthy();
        expect(screen.getAllByRole('group', { name: /camera, queued$/ })).toHaveLength(1);

        setTabHidden(true);
        await settle();

        expect(screen.getAllByRole('group', { name: /camera, paused$/ })).toHaveLength(5);
    });

    it('opens a tile fullscreen from the keyboard, not only by double click', async () => {
        mount();
        await settle();

        const tile = document.querySelector('[data-camera="curte"]') as HTMLElement;
        const request = vi.fn().mockResolvedValue(undefined);

        tile.requestFullscreen = request;

        fireEvent.click(screen.getByRole('button', { name: 'Fullscreen Curte' }));

        expect(request).toHaveBeenCalledTimes(1);
    });
});
