/**
 * The grid's contract with the MSE client, with a fake client standing in for go2rtc.
 *
 * These tests never open a WebSocket: the factory is injected, so what is asserted is the lifecycle
 * — one player per active tile, destroy on unmount or eviction, no player for an invisible tile,
 * a single audio lane and a codec refusal that never reaches the network.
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

    static emitAll(visible: (camera: string | undefined) => boolean) {
        for (const observer of StubObserver.instances) {
            observer.emit(visible);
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

    emit(visible: (camera: string | undefined) => boolean) {
        const entries = this.targets.map(
            (target) =>
                ({
                    target,
                    isIntersecting: visible((target as HTMLElement).dataset.camera),
                    intersectionRatio: 1,
                    time: 0,
                }) as IntersectionObserverEntry,
        );

        this.callback(entries, this as unknown as IntersectionObserver);
    }
}

const originalObserver = globalThis.IntersectionObserver;

beforeEach(() => {
    StubObserver.instances = [];
    globalThis.IntersectionObserver = StubObserver as unknown as typeof IntersectionObserver;
    window.localStorage.clear();
});

afterEach(() => {
    globalThis.IntersectionObserver = originalObserver;
    vi.useRealTimers();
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
        expect(
            screen.getByRole('button', { name: 'Mute garden' }).getAttribute('aria-pressed'),
        ).toBe('true');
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
        expect(screen.getByRole('alert').textContent).toContain('H.265');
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
        expect(screen.getByRole('alert').textContent).toContain('go2rtc closed the socket');
        expect(screen.getByRole('alert').textContent).toContain('Retrying automatically');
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
});
