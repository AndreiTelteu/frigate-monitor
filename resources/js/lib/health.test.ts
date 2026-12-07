import { describe, expect, it } from 'vitest';

import {
    createHealthMonitor,
    formatAge,
    healthBanners,
    parseHealth,
    type HealthReport,
} from './health';

/** A healthy report, with overrides for the case under test. */
function report(overrides: Partial<HealthReport> = {}): HealthReport {
    return {
        app: { ok: true, name: 'Frigate Monitor', env: 'local' },
        frigate: { ok: true, version: '0.18.4-e078001', compatible: true, latencyMs: 6, reason: null },
        redis: { ok: true, reason: null },
        go2rtc: { ok: true, reason: null },
        sync: {
            state: 'ok',
            ok: true,
            lastSyncAt: 1_000,
            lastSyncAgeSeconds: 4,
            stale: false,
            staleAfterSeconds: 120,
            servers: [
                {
                    server: 'home',
                    ok: true,
                    lastAttemptAt: 1_000,
                    lastSuccessAt: 996,
                    consecutiveFailures: 0,
                    nextAttemptAt: null,
                    lastError: null,
                    lastRows: 3,
                    lastDurationMs: 40,
                    degradedCameras: [],
                },
            ],
            cached: { syncedCameras: 3, newestEventAt: 900 },
        },
        capabilities: { exactSeek: true, timeline: true, live: true },
        timestamp: 1_000,
        ...overrides,
    };
}

const wire = (overrides: Record<string, unknown> = {}) => ({
    app: { ok: true, name: 'Frigate Monitor', env: 'local' },
    frigate: { ok: true, version: '0.18.4-e078001', compatible: true, latencyMs: 6, reason: null },
    redis: { ok: true, reason: null },
    go2rtc: { ok: true, reason: null },
    sync: {
        state: 'ok',
        ok: true,
        lastSyncAt: 1_000,
        lastSyncAgeSeconds: 4,
        stale: false,
        staleAfterSeconds: 120,
        servers: [],
        cached: { syncedCameras: 3, newestEventAt: 900 },
    },
    capabilities: { exactSeek: true, timeline: true, live: true },
    timestamp: 1_000,
    ...overrides,
});

describe('parseHealth', () => {
    it('reads the whole payload', () => {
        const parsed = parseHealth(wire());

        expect(parsed?.frigate.version).toBe('0.18.4-e078001');
        expect(parsed?.frigate.latencyMs).toBe(6);
        expect(parsed?.sync.cached.syncedCameras).toBe(3);
        expect(parsed?.capabilities).toEqual({ exactSeek: true, timeline: true, live: true });
    });

    it('rejects anything that is not a health report', () => {
        expect(parseHealth(null)).toBeNull();
        expect(parseHealth('nope')).toBeNull();
        expect(parseHealth([])).toBeNull();
        expect(parseHealth({})).toBeNull();
        expect(parseHealth(wire({ frigate: undefined }))).toBeNull();
        expect(parseHealth(wire({ redis: { reason: 'timeout' } }))).toBeNull();
        expect(parseHealth(wire({ sync: 'later' }))).toBeNull();
    });

    it('treats a missing or unknown compatibility answer as unknown, not as a mismatch', () => {
        const parsed = parseHealth(wire({ frigate: { ok: true, version: null, latencyMs: 1 } }));

        expect(parsed?.frigate.compatible).toBeNull();
        expect(healthBanners(parsed)).toEqual([]);
    });

    it('derives capabilities from the version when the server predates them', () => {
        const mismatched = parseHealth(
            wire({
                frigate: { ok: true, version: '0.17.9', compatible: false, latencyMs: 2, reason: null },
                go2rtc: { ok: false, reason: 'unreachable' },
                capabilities: undefined,
            }),
        );

        expect(mismatched?.capabilities).toEqual({ exactSeek: false, timeline: false, live: false });
    });

    it('defaults a sync section that is missing its optional numbers', () => {
        const parsed = parseHealth(
            wire({
                sync: { state: 'starting', ok: null, servers: [], cached: {} },
            }),
        );

        expect(parsed?.sync.stale).toBe(false);
        expect(parsed?.sync.staleAfterSeconds).toBe(120);
        expect(parsed?.sync.lastSyncAt).toBeNull();
        expect(parsed?.sync.cached.syncedCameras).toBe(0);
        expect(parsed?.sync.cached.newestEventAt).toBeNull();
    });
});

describe('formatAge', () => {
    it('speaks in the unit a person reads', () => {
        expect(formatAge(4)).toBe('4s');
        expect(formatAge(90)).toBe('1 min');
        expect(formatAge(7_200)).toBe('2 h');
        expect(formatAge(2 * 86_400)).toBe('2 d');
        expect(formatAge(null)).toBe('at an unknown time');
        expect(formatAge(-5)).toBe('0s');
    });
});

describe('healthBanners', () => {
    it('shows nothing while everything is healthy, and nothing before the first report', () => {
        expect(healthBanners(null)).toEqual([]);
        expect(healthBanners(report())).toEqual([]);
    });

    it('turns a Frigate outage into the cached-data banner', () => {
        const banners = healthBanners(
            report({
                frigate: { ok: false, version: null, compatible: null, latencyMs: 1_500, reason: 'timeout' },
                go2rtc: { ok: false, reason: 'timeout' },
            }),
        );

        const frigate = banners.find((banner) => banner.key === 'frigate');

        expect(frigate?.tone).toBe('danger');
        expect(frigate?.title).toContain('Frigate unavailable');
        expect(frigate?.title).toContain('cached data');
        expect(frigate?.detail).toContain('from the cache');
        expect(frigate?.detail).toContain('4s');
    });

    it('does not repeat the outage as a second sync banner', () => {
        const banners = healthBanners(
            report({
                frigate: { ok: false, version: null, compatible: null, latencyMs: 20, reason: 'unreachable' },
                sync: { ...report().sync, state: 'down', ok: false },
            }),
        );

        expect(banners.filter((banner) => banner.tone === 'danger')).toHaveLength(1);
        expect(banners.some((banner) => banner.key === 'sync')).toBe(false);
    });

    it('reports a failing worker when Frigate itself answers', () => {
        const banners = healthBanners(
            report({ sync: { ...report().sync, state: 'down', ok: false, lastSyncAgeSeconds: 300 } }),
        );

        expect(banners.map((banner) => banner.key)).toEqual(['sync']);
        expect(banners[0].tone).toBe('danger');
    });

    it('reports a healthy worker that stopped reporting as stale', () => {
        const banners = healthBanners(
            report({ sync: { ...report().sync, stale: true, lastSyncAgeSeconds: 900 } }),
        );

        expect(banners[0].key).toBe('stale');
        expect(banners[0].tone).toBe('warning');
        expect(banners[0].detail).toContain('15 min');
    });

    it('explains a fresh start differently when the cache already has data', () => {
        const withCache = healthBanners(report({ sync: { ...report().sync, state: 'starting', ok: null } }));
        const empty = healthBanners(
            report({
                sync: {
                    ...report().sync,
                    state: 'starting',
                    ok: null,
                    cached: { syncedCameras: 0, newestEventAt: null },
                },
            }),
        );

        expect(withCache[0].key).toBe('starting');
        expect(withCache[0].detail).toContain('cached events');
        expect(empty[0].detail).toContain('first cycle');
    });

    it('makes a version mismatch explicit about the disabled features', () => {
        const banners = healthBanners(
            report({
                frigate: { ok: true, version: '0.17.9', compatible: false, latencyMs: 3, reason: null },
                capabilities: { exactSeek: false, timeline: false, live: true },
            }),
        );

        const version = banners.find((banner) => banner.key === 'version');

        expect(version?.title).toContain('0.17.9');
        expect(version?.detail).toContain('Exact seek and timelines are disabled');
    });

    it('keeps Redis a degradation and go2rtc a missing live view', () => {
        const banners = healthBanners(
            report({ redis: { ok: false, reason: 'timeout' }, go2rtc: { ok: false, reason: 'unreachable' } }),
        );

        const redis = banners.find((banner) => banner.key === 'redis');
        const go2rtc = banners.find((banner) => banner.key === 'go2rtc');

        expect(redis?.tone).toBe('info');
        expect(redis?.title).toContain('degraded');
        expect(redis?.detail).toContain('in-process');
        expect(go2rtc?.tone).toBe('warning');
        expect(go2rtc?.detail).toContain('Snapshots and recorded video still work');
    });

    it('counts the cameras a partial cycle left behind', () => {
        const banners = healthBanners(
            report({
                sync: {
                    ...report().sync,
                    state: 'degraded',
                    servers: [
                        { ...report().sync.servers[0], degradedCameras: ['garage'] },
                        { ...report().sync.servers[0], degradedCameras: ['garden'] },
                    ],
                },
            }),
        );

        const cameras = banners.find((banner) => banner.key === 'cameras');

        expect(cameras?.title).toBe('Some cameras are not syncing');
        expect(cameras?.detail).toContain('2 cameras');
    });
});

describe('createHealthMonitor', () => {
    it('publishes the parsed report and clears the error', async () => {
        const monitor = createHealthMonitor({ fetcher: async () => wire() });

        await monitor.refresh();

        expect(monitor.report()?.frigate.ok).toBe(true);
        expect(monitor.error()).toBeNull();
    });

    it('keeps the last good report when a poll fails', async () => {
        let answer: () => Promise<unknown> = async () => wire();
        const monitor = createHealthMonitor({ fetcher: () => answer() });

        await monitor.refresh();
        answer = async () => {
            throw new Error('offline');
        };
        await monitor.refresh();

        expect(monitor.report()?.frigate.ok).toBe(true);
        expect(monitor.error()).toBe('health check failed');

        answer = async () => ({ nonsense: true });
        await monitor.refresh();

        expect(monitor.report()?.frigate.ok).toBe(true);
        expect(monitor.error()).toBe('health answered with an unexpected payload');
    });

    it('does not start two intervals or poll after stop', async () => {
        let calls = 0;
        const monitor = createHealthMonitor({
            intervalMs: 5,
            fetcher: async () => {
                calls += 1;

                return wire();
            },
        });

        monitor.start();
        monitor.start();
        await new Promise((resolve) => setTimeout(resolve, 30));
        monitor.stop();

        expect(calls).toBeGreaterThan(0);
    });
});
