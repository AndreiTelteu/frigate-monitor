/**
 * The `/api/health` contract and the banners the app shell shows.
 *
 * A Frigate outage, a stale sync, a wrong Frigate version, a down Redis or a down go2rtc all mean
 * "the data you are looking at may be older than it looks". This module turns the server's answer
 * into ordered banners, so the decision lives in one tested place instead of in the layout's JSX.
 *
 * The parser is deliberately defensive: every field is optional on the wire because the payload
 * grows with the app, and a malformed field must degrade to a missing fact, never to a crash or a
 * wrong "all good". An absent section drops the banner it would have driven.
 */

import { createSignal, type Accessor } from 'solid-js';

import { formatNumber, formatUnit, t } from '../i18n';

import type { ServerStatus } from './events';

export const HEALTH_URL = '/api/health';

/** The shell polls slowly: health is a status, not a live feed, and it costs upstream calls. */
export const HEALTH_POLL_MS = 15_000;

/** Why a dependency is down, as a stable code from the server; never a URL or a credential. */
export type HealthReason = string | null;

export type FrigateHealth = {
    ok: boolean;
    version: string | null;
    /** `null` when Frigate could not be asked; only `false` disables features. */
    compatible: boolean | null;
    latencyMs: number;
    reason: HealthReason;
};

export type ServiceHealth = {
    ok: boolean;
    reason: HealthReason;
};

export type SyncState = 'idle' | 'starting' | 'ok' | 'degraded' | 'down';

export type SyncHealth = {
    state: SyncState;
    /** `null` means no cycle has reported in this process, not "healthy". */
    ok: boolean | null;
    lastSyncAt: number | null;
    lastSyncAgeSeconds: number | null;
    stale: boolean;
    staleAfterSeconds: number;
    /** The worker's per-server detail, in the same shape as the stream's `sync.status`. */
    servers: ServerStatus['servers'];
    /** The persisted side of the cache, read from `sync_cursors`. */
    cached: {
        syncedCameras: number;
        newestEventAt: number | null;
    };
};

export type HealthCapabilities = {
    exactSeek: boolean;
    timeline: boolean;
    live: boolean;
};

export type HealthReport = {
    app: { ok: boolean; name: string | null; env: string | null };
    frigate: FrigateHealth;
    redis: ServiceHealth;
    go2rtc: ServiceHealth;
    sync: SyncHealth;
    capabilities: HealthCapabilities;
    /** Epoch seconds of the server's check. */
    timestamp: number;
};

export type BannerTone = 'danger' | 'warning' | 'info';

export type HealthBanner = {
    /** Stable identity, so a re-render does not recreate the same banner. */
    key: string;
    tone: BannerTone;
    title: string;
    detail: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bool(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback;
}

function numberOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
    return isRecord(value) ? value : null;
}

function parseService(value: unknown): ServiceHealth | null {
    const body = record(value);

    if (!body || typeof body.ok !== 'boolean') {
        return null;
    }

    return { ok: body.ok, reason: textOrNull(body.reason) };
}

const SYNC_STATES: readonly SyncState[] = ['idle', 'starting', 'ok', 'degraded', 'down'];

function parseSyncState(value: unknown): SyncState {
    return SYNC_STATES.includes(value as SyncState) ? (value as SyncState) : 'idle';
}

function parseServers(value: unknown): ServerStatus['servers'] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.filter(isRecord) as ServerStatus['servers'];
}

function parseSync(value: unknown): SyncHealth | null {
    const body = record(value);

    if (!body) {
        return null;
    }

    const cached = record(body.cached) ?? {};

    return {
        state: parseSyncState(body.state),
        ok: typeof body.ok === 'boolean' ? body.ok : null,
        lastSyncAt: numberOrNull(body.lastSyncAt),
        lastSyncAgeSeconds: numberOrNull(body.lastSyncAgeSeconds),
        stale: bool(body.stale, false),
        staleAfterSeconds: numberOrNull(body.staleAfterSeconds) ?? 120,
        servers: parseServers(body.servers),
        cached: {
            syncedCameras: numberOrNull(cached.syncedCameras) ?? 0,
            newestEventAt: numberOrNull(cached.newestEventAt),
        },
    };
}

function parseFrigate(value: unknown): FrigateHealth | null {
    const body = record(value);

    if (!body || typeof body.ok !== 'boolean') {
        return null;
    }

    return {
        ok: body.ok,
        version: textOrNull(body.version),
        // An unknown answer (missing, null, a malformed type) is not a mismatch.
        compatible: typeof body.compatible === 'boolean' ? body.compatible : null,
        latencyMs: numberOrNull(body.latencyMs) ?? 0,
        reason: textOrNull(body.reason),
    };
}

function parseCapabilities(value: unknown, frigate: FrigateHealth, go2rtc: ServiceHealth): HealthCapabilities {
    const body = record(value);

    if (body) {
        return {
            exactSeek: bool(body.exactSeek, true),
            timeline: bool(body.timeline, true),
            live: bool(body.live, go2rtc.ok),
        };
    }

    // An older server that predates `capabilities`: derive them from the same rule it would use,
    // so a version mismatch still disables seek instead of silently staying on.
    const versionSupported = frigate.compatible !== false;

    return {
        exactSeek: versionSupported,
        timeline: versionSupported,
        live: go2rtc.ok,
    };
}

/**
 * One `/api/health` body, or `null` when it is not a health report at all.
 *
 * A section that is missing or malformed is absorbed by defaults that keep the app quiet (no
 * banner) rather than by a banner claiming a fact the server never sent.
 */
export function parseHealth(value: unknown): HealthReport | null {
    const body = record(value);

    if (!body) {
        return null;
    }

    const frigate = parseFrigate(body.frigate);
    const redis = parseService(body.redis);
    const go2rtc = parseService(body.go2rtc);
    const sync = parseSync(body.sync);

    if (!frigate || !redis || !go2rtc || !sync) {
        return null;
    }

    const app = record(body.app) ?? {};

    return {
        app: {
            ok: bool(app.ok, true),
            name: textOrNull(app.name),
            env: textOrNull(app.env),
        },
        frigate,
        redis,
        go2rtc,
        sync,
        capabilities: parseCapabilities(body.capabilities, frigate, go2rtc),
        timestamp: numberOrNull(body.timestamp) ?? 0,
    };
}

/** `42s`, `3 min`, `2 h`, `1 d`; a missing age is said, not hidden. */
export function formatAge(seconds: number | null | undefined): string {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
        return t('time.unknown');
    }

    const total = Math.max(0, Math.round(seconds));

    if (total < 60) return t('time.ageSeconds', { value: formatNumber(total, { maximum: 0 }) });
    if (total < 3_600) return formatUnit(Math.floor(total / 60), 'minute');
    if (total < 86_400) return formatUnit(Math.floor(total / 3_600), 'hour');

    return formatUnit(Math.floor(total / 86_400), 'day');
}

function outageDetail(frigate: FrigateHealth, sync: SyncHealth): string {
    const reason = frigate.reason;

    if (reason === 'no_server') {
        return t('health.frigateDown.noServer');
    }

    if (reason === 'unauthorized' || reason === 'forbidden') {
        return t('health.frigateDown.unauthorized');
    }

    const age =
        sync.lastSyncAgeSeconds !== null ? formatAge(sync.lastSyncAgeSeconds) : null;
    const cached = sync.cached.syncedCameras > 0;

    if (cached && age !== null) {
        return t('health.frigateDown.cached.aged', { age });
    }

    if (cached) {
        return t('health.frigateDown.cached.unknownAge');
    }

    return age !== null
        ? t('health.frigateDown.empty.aged', { age })
        : t('health.frigateDown.empty.unknownAge');
}

/**
 * The banners to show, most urgent first. Empty means everything the app knows about is healthy
 * (or the report has not arrived yet).
 *
 * Frigate-outage and version-mismatch are separate facts and both may show: the outage explains
 * missing data, the mismatch explains disabled seek.
 */
export function healthBanners(report: HealthReport | null): HealthBanner[] {
    if (!report) {
        return [];
    }

    const { frigate, redis, go2rtc, sync } = report;
    const banners: HealthBanner[] = [];

    if (!frigate.ok) {
        banners.push({
            key: 'frigate',
            tone: 'danger',
            title: t('health.frigateDown.title'),
            detail: outageDetail(frigate, sync),
        });
    } else if (sync.state === 'down') {
        banners.push({
            key: 'sync',
            tone: 'danger',
            title: t('health.syncDown.title'),
            detail: t('health.syncDown.detail'),
        });
    }

    if (sync.stale) {
        banners.push({
            key: 'stale',
            tone: 'warning',
            title: t('health.stale.title'),
            detail: t('health.stale.detail', { age: formatAge(sync.lastSyncAgeSeconds) }),
        });
    }

    if (sync.state === 'starting') {
        banners.push({
            key: 'starting',
            tone: 'info',
            title: t('health.starting.title'),
            detail:
                sync.cached.syncedCameras > 0
                    ? t('health.starting.cached')
                    : t('health.starting.empty'),
        });
    }

    if (frigate.compatible === false) {
        banners.push({
            key: 'version',
            tone: 'warning',
            title: t('health.version.title', {
                version: frigate.version ?? t('health.version.build'),
            }),
            detail: t('health.version.detail'),
        });
    }

    if (sync.state === 'degraded') {
        const cameras = new Set<string>();

        for (const server of sync.servers) {
            for (const camera of server.degradedCameras ?? []) {
                cameras.add(camera);
            }
        }

        banners.push({
            key: 'cameras',
            tone: 'warning',
            title: t('health.cameras.title'),
            detail: t('health.cameras.detail', { count: cameras.size || 1 }),
        });
    }

    if (!redis.ok) {
        banners.push({
            key: 'redis',
            tone: 'info',
            title: t('health.redis.title'),
            detail: t('health.redis.detail'),
        });
    }

    if (!go2rtc.ok) {
        banners.push({
            key: 'go2rtc',
            tone: 'warning',
            title: t('health.go2rtc.title'),
            detail: t('health.go2rtc.detail'),
        });
    }

    return banners;
}

/** The subset of `fetch` the monitor needs, so tests can drive it. */
export type HealthFetcher = (url: string) => Promise<unknown>;

export type HealthMonitorOptions = {
    url?: string;
    intervalMs?: number;
    /** Injected by tests; defaults to a same-origin `fetch` of the JSON body. */
    fetcher?: HealthFetcher;
};

export type HealthMonitor = {
    report: Accessor<HealthReport | null>;
    /** Why the last poll produced nothing: the banner keeps the previous report visible. */
    error: Accessor<string | null>;
    refresh: () => Promise<void>;
    start: () => void;
    stop: () => void;
};

async function fetchHealth(url: string): Promise<unknown> {
    const response = await fetch(url, {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
    });

    if (!response.ok) {
        throw new Error(`health answered ${response.status}`);
    }

    return response.json();
}

/**
 * Poll `/api/health`. One request at a time: a slow health check must not pile up tabs' worth of
 * requests on Frigate, so a tick that arrives while the previous one is unanswered is skipped.
 */
export function createHealthMonitor(options: HealthMonitorOptions = {}): HealthMonitor {
    const url = options.url ?? HEALTH_URL;
    const intervalMs = options.intervalMs ?? HEALTH_POLL_MS;
    const fetcher = options.fetcher ?? fetchHealth;

    const [report, setReport] = createSignal<HealthReport | null>(null);
    const [error, setError] = createSignal<string | null>(null);

    let timer: ReturnType<typeof setInterval> | null = null;
    let loading = false;
    let stopped = false;

    const refresh = async () => {
        if (stopped || loading) {
            return;
        }

        loading = true;

        try {
            const parsed = parseHealth(await fetcher(url));

            if (parsed) {
                setReport(parsed);
                setError(null);
            } else {
                setError('health answered with an unexpected payload');
            }
        } catch {
            // Keep the last good report: a failed poll is not evidence that the dependencies died.
            setError('health check failed');
        } finally {
            loading = false;
        }
    };

    const start = () => {
        if (timer !== null || stopped) {
            return;
        }

        void refresh();
        timer = setInterval(() => void refresh(), intervalMs);
    };

    const stop = () => {
        stopped = true;

        if (timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    };

    return { report, error, refresh, start, stop };
}
