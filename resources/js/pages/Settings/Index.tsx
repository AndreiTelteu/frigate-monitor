import { For, Show, createSignal } from 'solid-js';

import AppLayout from '../../layouts/AppLayout';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import Select from '../../components/ui/Select';
import { HOVER_PREVIEW_WARNING } from '../../lib/thumbnails';
import { formatAge } from '../../lib/health';
import {
    LIVE_LAYOUTS,
    MODE_INFO,
    PLAYBACK_MODES,
    PLAYBACK_RATES,
    readPreferences,
    resetPreferences,
    storeDefaultCamera,
    storeHoverPreview,
    storeLayoutPreference,
    storeModePreference,
    storeMuted,
    storeRatePreference,
    type LiveLayout,
    type PlaybackMode,
} from '../../lib/settings';

type ServerSummary = {
    id: number;
    name: string;
    baseUrl: string;
    username: string | null;
    verifyTls: boolean;
    isActive: boolean;
    hasCredentials: boolean;
    frigateVersion: string | null;
    lastSyncedAt: number | null;
    lastError: string | null;
};

type CameraSummary = {
    id: number;
    name: string;
    friendlyName: string | null;
    enabled: boolean;
    width: number | null;
    height: number | null;
};

type SyncServer = {
    serverId: number;
    server: string;
    ok: boolean;
    lastSuccessAt: number | null;
    consecutiveFailures: number;
    lastError: string | null;
    lastRows: number;
    lastDurationMs: number;
    degradedCameras: string[];
};

type SyncStatus = {
    state: 'idle' | 'starting' | 'ok' | 'degraded' | 'down';
    ok: boolean | null;
    lastSyncAt: number | null;
    lastSyncAgeSeconds: number | null;
    stale: boolean;
    staleAfterSeconds: number;
    servers: SyncServer[];
    cached: { syncedCameras: number; newestEventAt: number | null };
};

type CacheSettings = {
    retentionDays: number;
    defaultDays: number;
    minDays: number;
    maxDays: number;
};

type SettingsProps = {
    servers: ServerSummary[];
    cameras: CameraSummary[];
    syncStatus: SyncStatus;
    cache: CacheSettings;
    csrfToken: string;
    status?: string | null;
    errors?: Record<string, string | undefined>;
};

type ProbeResult = {
    ok: boolean;
    version: string | null;
    compatible: boolean | null;
    latencyMs: number;
    reason: string | null;
    message: string;
};

const SECTION = 'rounded-panel border border-line bg-surface p-4 sm:p-5';
const SECTION_TITLE = 'text-sm font-semibold tracking-tight text-fg';
const HINT = 'text-xs text-fg-muted';
const FIELD_LABEL = 'block text-xs font-medium text-fg-muted';

const SYNC_TONE: Record<SyncStatus['state'], 'neutral' | 'accent' | 'success' | 'warning' | 'danger'> = {
    idle: 'neutral',
    starting: 'accent',
    ok: 'success',
    degraded: 'warning',
    down: 'danger',
};

const SYNC_LABEL: Record<SyncStatus['state'], string> = {
    idle: 'Idle — no server configured',
    starting: 'Starting — no cycle reported yet',
    ok: 'Healthy',
    degraded: 'Degraded',
    down: 'Failing',
};

function storage(): Storage | null {
    return typeof window === 'undefined' ? null : window.localStorage;
}

function formatTime(seconds: number | null): string {
    if (seconds === null || !Number.isFinite(seconds)) {
        return 'never';
    }

    return new Date(seconds * 1_000).toLocaleString();
}

function cameraLabel(camera: CameraSummary): string {
    return camera.friendlyName?.trim() || camera.name;
}

export default function Index(props: SettingsProps) {
    const storageRef = () => storage();
    const selectableCameras = () => props.cameras.filter((camera) => camera.enabled);
    const initial = readPreferences(
        storageRef(),
        selectableCameras().map((camera) => camera.name),
    );

    const [layout, setLayout] = createSignal<LiveLayout>(initial.layout);
    const [mode, setMode] = createSignal<PlaybackMode>(initial.mode);
    const [rate, setRate] = createSignal(initial.rate);
    const [muted, setMuted] = createSignal(initial.muted);
    const [defaultCamera, setDefaultCamera] = createSignal(initial.defaultCamera);
    const [hoverPreview, setHoverPreview] = createSignal(initial.hoverPreview);

    const active = () => props.servers.find((server) => server.isActive) ?? props.servers[0] ?? null;

    const chooseLayout = (value: string) => {
        setLayout(value as LiveLayout);
        storeLayoutPreference(storageRef(), value as LiveLayout);
    };

    const chooseMode = (value: string) => {
        setMode(value as PlaybackMode);
        storeModePreference(storageRef(), value as PlaybackMode);
    };

    const chooseRate = (value: string) => {
        const next = Number(value);

        setRate(next);
        storeRatePreference(storageRef(), next);
    };

    const chooseMuted = (value: boolean) => {
        setMuted(value);
        storeMuted(storageRef(), value);
    };

    const chooseDefaultCamera = (value: string) => {
        const next = value === '' ? null : value;

        setDefaultCamera(next);
        storeDefaultCamera(storageRef(), next);
    };

    const chooseHoverPreview = (value: boolean) => {
        setHoverPreview(value);
        storeHoverPreview(storageRef(), value);
    };

    const resetAll = () => {
        resetPreferences(storageRef());

        const defaults = readPreferences(
            storageRef(),
            selectableCameras().map((camera) => camera.name),
        );

        setLayout(defaults.layout);
        setMode(defaults.mode);
        setRate(defaults.rate);
        setMuted(defaults.muted);
        setDefaultCamera(defaults.defaultCamera);
        setHoverPreview(defaults.hoverPreview);
    };

    return (
        <AppLayout>
            <div class="space-y-5">
                <header class="space-y-1">
                    <h1 class="text-lg font-semibold tracking-tight text-fg">Settings</h1>
                    <p class={HINT}>
                        The Frigate server and its credentials, which cameras appear, and the playback
                        preferences this browser remembers.
                    </p>
                </header>

                <Show when={props.status}>
                    <p
                        role="status"
                        class="rounded-panel border border-accent/40 bg-accent/10 px-3 py-2 text-sm text-fg"
                    >
                        {props.status}
                    </p>
                </Show>

                <CredentialsNotice servers={props.servers} />

                <ServerSection
                    server={active()}
                    csrfToken={props.csrfToken}
                    errors={props.errors}
                />

                <Show when={props.servers.length > 0}>
                    <section class={`${SECTION} space-y-3`}>
                        <div class="space-y-1">
                            <h2 class={SECTION_TITLE}>Configured servers</h2>
                            <p class={HINT}>
                                One server is active in this version. The sync worker, the health check
                                and the Frigate login all read the active row.
                            </p>
                        </div>

                        <ul class="space-y-2">
                            <For each={props.servers}>
                                {(server) => (
                                    <li class="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-raised px-3 py-2">
                                        <Badge tone={server.isActive ? 'success' : 'neutral'}>
                                            {server.isActive ? 'Active' : 'Inactive'}
                                        </Badge>
                                        <span class="text-sm font-medium text-fg">{server.name}</span>
                                        <span class="font-mono text-xs text-fg-muted">{server.baseUrl}</span>
                                        <Badge tone={server.hasCredentials ? 'info' : 'warning'}>
                                            {server.hasCredentials ? 'password stored' : 'no password'}
                                        </Badge>
                                        <span class="text-2xs text-fg-subtle">
                                            Frigate {server.frigateVersion ?? 'unknown'} · synced{' '}
                                            {formatTime(server.lastSyncedAt)}
                                        </span>
                                        <Show when={server.lastError}>
                                            <span class="w-full text-xs text-danger">{server.lastError}</span>
                                        </Show>
                                    </li>
                                )}
                            </For>
                        </ul>
                    </section>
                </Show>

                <CameraSection cameras={props.cameras} csrfToken={props.csrfToken} errors={props.errors} />

                <section class={`${SECTION} space-y-4`}>
                    <div class="space-y-1">
                        <h2 class={SECTION_TITLE}>Preferences</h2>
                        <p class={HINT}>
                            Saved in this browser only — no account data leaves the server. The live
                            grid and the player read these same values.
                        </p>
                    </div>

                    <div class="grid gap-4 sm:grid-cols-2">
                        <div class="space-y-1.5">
                            <label for="pref-layout" class={FIELD_LABEL}>
                                Live layout
                            </label>
                            <Select
                                id="pref-layout"
                                value={layout()}
                                onChange={(event) => chooseLayout(event.currentTarget.value)}
                            >
                                <For each={LIVE_LAYOUTS}>
                                    {(choice) => <option value={choice}>{choice}</option>}
                                </For>
                            </Select>
                        </div>

                        <div class="space-y-1.5">
                            <label for="pref-mode" class={FIELD_LABEL}>
                                Review mode
                            </label>
                            <Select
                                id="pref-mode"
                                value={mode()}
                                onChange={(event) => chooseMode(event.currentTarget.value)}
                            >
                                <For each={PLAYBACK_MODES}>
                                    {(choice) => (
                                        <option value={choice}>{MODE_INFO[choice].label}</option>
                                    )}
                                </For>
                            </Select>
                            <p class={HINT}>{MODE_INFO[mode()].description}</p>
                        </div>

                        <div class="space-y-1.5">
                            <label for="pref-rate" class={FIELD_LABEL}>
                                Playback speed
                            </label>
                            <Select
                                id="pref-rate"
                                value={String(rate())}
                                onChange={(event) => chooseRate(event.currentTarget.value)}
                            >
                                <For each={PLAYBACK_RATES}>
                                    {(choice) => <option value={String(choice)}>{choice}×</option>}
                                </For>
                            </Select>
                        </div>

                        <div class="space-y-1.5">
                            <label for="pref-camera" class={FIELD_LABEL}>
                                Default camera
                            </label>
                            <Select
                                id="pref-camera"
                                value={defaultCamera() ?? ''}
                                onChange={(event) => chooseDefaultCamera(event.currentTarget.value)}
                            >
                                <option value="">No default</option>
                                <For each={selectableCameras()}>
                                    {(camera) => (
                                        <option value={camera.name}>{cameraLabel(camera)}</option>
                                    )}
                                </For>
                            </Select>
                        </div>
                    </div>

                    <div class="space-y-3 border-t border-line pt-4">
                        <label class="flex items-start gap-2 text-sm text-fg">
                            <input
                                type="checkbox"
                                checked={muted()}
                                class="mt-0.5 size-4 rounded border-line"
                                onChange={(event) => chooseMuted(event.currentTarget.checked)}
                            />
                            <span>
                                Mute by default
                                <span class="block text-xs text-fg-muted">
                                    The preferred mute state for the player.
                                </span>
                            </span>
                        </label>

                        <label class="flex items-start gap-2 text-sm text-fg">
                            <input
                                type="checkbox"
                                checked={hoverPreview()}
                                class="mt-0.5 size-4 rounded border-line"
                                onChange={(event) => chooseHoverPreview(event.currentTarget.checked)}
                            />
                            <span>
                                Hover previews on event cards
                                <span class="block text-xs text-warning">{HOVER_PREVIEW_WARNING}</span>
                            </span>
                        </label>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <Button variant="secondary" size="sm" onClick={resetAll}>
                            Reset preferences
                        </Button>
                        <span class={HINT}>Defaults: 2×2, review mode, 1×, muted, no default camera.</span>
                    </div>
                </section>

                <CacheSection cache={props.cache} csrfToken={props.csrfToken} errors={props.errors} />

                <SyncSection sync={props.syncStatus} csrfToken={props.csrfToken} />
            </div>
        </AppLayout>
    );
}

function CredentialsNotice(props: { servers: ServerSummary[] }) {
    const missing = () => props.servers.length === 0 || !props.servers.some((server) => server.hasCredentials);

    return (
        <Show when={missing()}>
            <div role="alert" class="rounded-panel border border-warning/40 bg-warning/8 px-3 py-2">
                <p class="text-sm font-medium text-warning">No Frigate credentials are stored</p>
                <p class="mt-1 text-xs text-fg-muted">
                    The monitor currently talks to Frigate anonymously. That only works while Frigate's
                    own authentication is disabled; add the username and password below so the sync
                    worker and the browser's Frigate login can authenticate. Credentials are encrypted
                    with the application key and are never sent back to the browser.
                </p>
            </div>
        </Show>
    );
}

function ServerSection(props: {
    server: ServerSummary | null;
    csrfToken: string;
    errors?: Record<string, string | undefined>;
}) {
    const [probing, setProbing] = createSignal(false);
    const [probe, setProbe] = createSignal<ProbeResult | null>(null);

    let form: HTMLFormElement | undefined;

    const test = async () => {
        if (!form) {
            return;
        }

        setProbing(true);
        setProbe(null);

        try {
            const body = new URLSearchParams();

            for (const [key, value] of new FormData(form).entries()) {
                if (typeof value === 'string') {
                    body.set(key, value);
                }
            }

            const response = await fetch('/settings/server/test', {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    accept: 'application/json',
                    'content-type': 'application/x-www-form-urlencoded',
                },
                body,
            });

            if (!response.ok) {
                setProbe({
                    ok: false,
                    version: null,
                    compatible: null,
                    latencyMs: 0,
                    reason: 'request_failed',
                    message: `The probe request failed (${response.status}). Save the form and check the server.`,
                });

                return;
            }

            setProbe((await response.json()) as ProbeResult);
        } catch {
            setProbe({
                ok: false,
                version: null,
                compatible: null,
                latencyMs: 0,
                reason: 'request_failed',
                message: 'The probe request could not be sent. Check the connection and try again.',
            });
        } finally {
            setProbing(false);
        }
    };

    return (
        <section class={`${SECTION} space-y-4`}>
            <div class="space-y-1">
                <h2 class={SECTION_TITLE}>Frigate server</h2>
                <p class={HINT}>
                    The address the sync worker calls. The password is write-only: it is encrypted and
                    never read back into this page.
                </p>
            </div>

            <form ref={form} method="post" action="/settings/server" class="space-y-4">
                <input type="hidden" name="_token" value={props.csrfToken} />

                <div class="space-y-1.5">
                    <label for="base_url" class={FIELD_LABEL}>
                        Base URL
                    </label>
                    <Input
                        id="base_url"
                        name="base_url"
                        type="url"
                        required
                        placeholder="http://frigate.local:5000"
                        value={props.server?.baseUrl ?? ''}
                        invalid={Boolean(props.errors?.base_url)}
                    />
                    <Show when={props.errors?.base_url}>
                        <p class="text-xs text-danger">{props.errors?.base_url}</p>
                    </Show>
                </div>

                <div class="grid gap-4 sm:grid-cols-2">
                    <div class="space-y-1.5">
                        <label for="username" class={FIELD_LABEL}>
                            Username
                        </label>
                        <Input
                            id="username"
                            name="username"
                            autocomplete="username"
                            placeholder="Leave empty when Frigate has auth disabled"
                            value={props.server?.username ?? ''}
                            invalid={Boolean(props.errors?.username)}
                        />
                    </div>

                    <div class="space-y-1.5">
                        <label for="password" class={FIELD_LABEL}>
                            Password
                        </label>
                        <Input
                            id="password"
                            name="password"
                            type="password"
                            autocomplete="new-password"
                            placeholder={
                                props.server?.hasCredentials
                                    ? 'Leave blank to keep the stored password'
                                    : 'Frigate password'
                            }
                            invalid={Boolean(props.errors?.password)}
                        />
                        <Show when={props.errors?.password}>
                            <p class="text-xs text-danger">{props.errors?.password}</p>
                        </Show>
                    </div>
                </div>

                <div class="grid gap-4 sm:grid-cols-2">
                    <div class="space-y-1.5">
                        <label for="verify_tls" class={FIELD_LABEL}>
                            TLS certificate
                        </label>
                        <Select
                            id="verify_tls"
                            name="verify_tls"
                            value={props.server?.verifyTls === false ? '0' : '1'}
                        >
                            <option value="1">Verify the certificate</option>
                            <option value="0">Accept a self-signed certificate</option>
                        </Select>
                    </div>

                    <div class="space-y-1.5">
                        <label for="is_active" class={FIELD_LABEL}>
                            Server state
                        </label>
                        <Select
                            id="is_active"
                            name="is_active"
                            value={props.server?.isActive === false ? '0' : '1'}
                        >
                            <option value="1">Active — sync and probe this server</option>
                            <option value="0">Inactive — keep the row, do not sync</option>
                        </Select>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <Button type="submit">Save server</Button>
                    <Button type="button" variant="secondary" disabled={probing()} onClick={() => void test()}>
                        {probing() ? 'Testing…' : 'Test connection'}
                    </Button>
                    <span class={HINT}>Test calls /api/version without saving the form.</span>
                </div>
            </form>

            <Show when={probe()}>
                {(result) => (
                    <div
                        role={result().ok ? 'status' : 'alert'}
                        class="rounded-control border px-3 py-2 text-sm"
                        classList={{
                            'border-success/40 bg-success/10 text-fg': result().ok,
                            'border-danger/40 bg-danger/10 text-fg': !result().ok,
                        }}
                    >
                        <div class="flex flex-wrap items-center gap-2">
                            <Badge tone={result().ok ? 'success' : 'danger'}>
                                {result().ok ? 'Connected' : 'Failed'}
                            </Badge>
                            <span class="font-mono text-xs text-fg-muted">
                                {result().version ?? result().reason ?? 'no answer'} · {result().latencyMs} ms
                            </span>
                        </div>
                        <p class="mt-1 text-xs text-fg-muted">{result().message}</p>
                    </div>
                )}
            </Show>
        </section>
    );
}

function CameraSection(props: {
    cameras: CameraSummary[];
    csrfToken: string;
    errors?: Record<string, string | undefined>;
}) {
    return (
        <section class={`${SECTION} space-y-4`}>
            <div class="space-y-1">
                <h2 class={SECTION_TITLE}>Cameras</h2>
                <p class={HINT}>
                    Disabled cameras disappear from the event filters, the live grid and the default
                    camera list. The display name is what the filters and tiles show.
                </p>
            </div>

            <Show
                when={props.cameras.length > 0}
                fallback={
                    <p class={HINT}>
                        No cameras yet. The catalogue is filled by the first successful sync with
                        Frigate.
                    </p>
                }
            >
                <ul class="space-y-3">
                    <For each={props.cameras}>
                        {(camera) => (
                            <li>
                                <form
                                    method="post"
                                    action={`/settings/cameras/${encodeURIComponent(camera.name)}`}
                                    class="grid items-end gap-3 rounded-control border border-line bg-surface-raised p-3 sm:grid-cols-[1fr_1fr_12rem_auto]"
                                >
                                    <input type="hidden" name="_token" value={props.csrfToken} />

                                    <div class="space-y-1.5">
                                        <span class={FIELD_LABEL}>Camera</span>
                                        <span class="block font-mono text-sm text-fg">{camera.name}</span>
                                        <span class="text-2xs text-fg-subtle">
                                            {camera.width && camera.height
                                                ? `${camera.width}×${camera.height}`
                                                : 'resolution unknown'}
                                        </span>
                                    </div>

                                    <div class="space-y-1.5">
                                        <label for={`friendly-${camera.id}`} class={FIELD_LABEL}>
                                            Display name
                                        </label>
                                        <Input
                                            id={`friendly-${camera.id}`}
                                            name="friendly_name"
                                            value={camera.friendlyName ?? ''}
                                            placeholder={camera.name}
                                            invalid={Boolean(props.errors?.friendly_name)}
                                        />
                                    </div>

                                    <div class="space-y-1.5">
                                        <label for={`enabled-${camera.id}`} class={FIELD_LABEL}>
                                            Visibility
                                        </label>
                                        <Select
                                            id={`enabled-${camera.id}`}
                                            name="enabled"
                                            value={camera.enabled ? '1' : '0'}
                                        >
                                            <option value="1">Shown</option>
                                            <option value="0">Hidden</option>
                                        </Select>
                                    </div>

                                    <Button type="submit" variant="secondary" size="sm">
                                        Save
                                    </Button>
                                </form>
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </section>
    );
}

function CacheSection(props: {
    cache: CacheSettings;
    csrfToken: string;
    errors?: Record<string, string | undefined>;
}) {
    return (
        <section class={`${SECTION} space-y-4`}>
            <div class="space-y-1">
                <h2 class={SECTION_TITLE}>Cache retention</h2>
                <p class={HINT}>
                    Event metadata is kept locally for this many days so the grid opens without the
                    NVR. Recordings never live here; Frigate keeps and deletes the media itself.
                </p>
            </div>

            <form method="post" action="/settings/cache" class="flex flex-wrap items-end gap-3">
                <input type="hidden" name="_token" value={props.csrfToken} />

                <div class="w-40 space-y-1.5">
                    <label for="retention_days" class={FIELD_LABEL}>
                        Days of metadata
                    </label>
                    <Input
                        id="retention_days"
                        name="retention_days"
                        type="number"
                        required
                        min={props.cache.minDays}
                        max={props.cache.maxDays}
                        value={props.cache.retentionDays}
                        invalid={Boolean(props.errors?.retention_days)}
                    />
                </div>

                <Button type="submit" variant="secondary" size="sm">
                    Save retention
                </Button>

                <p class={`${HINT} w-full`}>
                    Allowed {props.cache.minDays}–{props.cache.maxDays} days; the default is{' '}
                    {props.cache.defaultDays}.
                </p>
                <Show when={props.errors?.retention_days}>
                    <p class="text-xs text-danger">{props.errors?.retention_days}</p>
                </Show>
            </form>
        </section>
    );
}

function SyncSection(props: { sync: SyncStatus; csrfToken: string }) {
    return (
        <section class={`${SECTION} space-y-4`}>
            <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="space-y-1">
                    <h2 class={SECTION_TITLE}>Sync</h2>
                    <p class={HINT}>
                        The worker polls Frigate every 15 s in this process. A manual run uses the same
                        cycle and writes its result to the status below.
                    </p>
                </div>

                <form method="post" action="/settings/sync">
                    <input type="hidden" name="_token" value={props.csrfToken} />
                    <Button type="submit" size="sm">
                        Sync now
                    </Button>
                </form>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <Badge tone={SYNC_TONE[props.sync.state]}>{SYNC_LABEL[props.sync.state]}</Badge>
                <span class="text-xs text-fg-muted">
                    Last successful cycle {formatAge(props.sync.lastSyncAgeSeconds)} ago
                    <Show when={props.sync.stale}>
                        {' '}
                        — stale, expected within {formatAge(props.sync.staleAfterSeconds)}
                    </Show>
                </span>
            </div>

            <dl class="grid gap-3 text-xs sm:grid-cols-3">
                <div class="rounded-control border border-line bg-surface-raised px-3 py-2">
                    <dt class="text-fg-subtle">Synced cameras</dt>
                    <dd class="text-sm font-medium text-fg">{props.sync.cached.syncedCameras}</dd>
                </div>
                <div class="rounded-control border border-line bg-surface-raised px-3 py-2">
                    <dt class="text-fg-subtle">Newest cached event</dt>
                    <dd class="text-sm font-medium text-fg">
                        {formatTime(props.sync.cached.newestEventAt)}
                    </dd>
                </div>
                <div class="rounded-control border border-line bg-surface-raised px-3 py-2">
                    <dt class="text-fg-subtle">Last cycle</dt>
                    <dd class="text-sm font-medium text-fg">{formatTime(props.sync.lastSyncAt)}</dd>
                </div>
            </dl>

            <Show when={props.sync.servers.length > 0}>
                <ul class="space-y-2">
                    <For each={props.sync.servers}>
                        {(server) => (
                            <li class="rounded-control border border-line bg-surface-raised px-3 py-2 text-xs">
                                <div class="flex flex-wrap items-center gap-2">
                                    <Badge tone={server.ok ? 'success' : 'danger'}>
                                        {server.ok ? 'Healthy' : 'Failing'}
                                    </Badge>
                                    <span class="font-medium text-fg">{server.server}</span>
                                    <span class="text-fg-muted">
                                        {server.lastRows} row(s) in {server.lastDurationMs} ms
                                    </span>
                                    <Show when={server.degradedCameras.length > 0}>
                                        <span class="text-warning">
                                            {server.degradedCameras.length} camera(s) failed
                                        </span>
                                    </Show>
                                </div>
                                <Show when={server.lastError}>
                                    <p class="mt-1 text-danger">{server.lastError}</p>
                                </Show>
                            </li>
                        )}
                    </For>
                </ul>
            </Show>
        </section>
    );
}
