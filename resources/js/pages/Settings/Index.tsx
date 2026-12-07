import { For, Show, createSignal } from 'solid-js';

import AppLayout from '../../layouts/AppLayout';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import Select from '../../components/ui/Select';
import { hoverPreviewWarning } from '../../lib/thumbnails';
import { formatAge } from '../../lib/health';
import { LOCALES, DEFAULT_LOCALE, applyLocale, formatMoment, formatUnit, locale, t, type Locale, type MessageKey } from '../../i18n';
import {
    LIVE_LAYOUTS,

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

const SYNC_LABEL: Record<SyncStatus['state'], MessageKey> = {
    idle: 'settings.sync.state.idle',
    starting: 'settings.sync.state.starting',
    ok: 'settings.sync.state.ok',
    degraded: 'settings.sync.state.degraded',
    down: 'settings.sync.state.down',
};

function storage(): Storage | null {
    return typeof window === 'undefined' ? null : window.localStorage;
}

function formatTime(seconds: number | null): string {
    if (seconds === null || !Number.isFinite(seconds)) {
        return t('common.never');
    }

    return formatMoment(seconds);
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

    const chooseLanguage = (value: string) => {
        const next = (LOCALES.includes(value as Locale) ? value : DEFAULT_LOCALE) as Locale;

        applyLocale(next, storageRef());
    };

    const resetAll = () => {
        resetPreferences(storageRef());
        applyLocale(DEFAULT_LOCALE, storageRef());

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
                    <h1 class="text-lg font-semibold tracking-tight text-fg">{t('settings.title')}</h1>
                    <p class={HINT}>
                        {t('settings.intro')}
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
                            <h2 class={SECTION_TITLE}>{t('settings.servers.title')}</h2>
                            <p class={HINT}>
                                {t('settings.servers.detail')}
                            </p>
                        </div>

                        <ul class="space-y-2">
                            <For each={props.servers}>
                                {(server) => (
                                    <li class="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-raised px-3 py-2">
                                        <Badge tone={server.isActive ? 'success' : 'neutral'}>
                                            {server.isActive
                                                ? t('settings.servers.active')
                                                : t('settings.servers.inactive')}
                                        </Badge>
                                        <span class="text-sm font-medium text-fg">{server.name}</span>
                                        <span class="font-mono text-xs text-fg-muted">{server.baseUrl}</span>
                                        <Badge tone={server.hasCredentials ? 'info' : 'warning'}>
                                            {server.hasCredentials
                                                ? t('settings.servers.passwordStored')
                                                : t('settings.servers.noPassword')}
                                        </Badge>
                                        <span class="text-2xs text-fg-subtle">
                                            {t('settings.servers.synced', {
                                                version: server.frigateVersion ?? t('common.unknown'),
                                                moment: formatTime(server.lastSyncedAt),
                                            })}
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
                        <h2 class={SECTION_TITLE}>{t('settings.preferences.title')}</h2>
                        <p class={HINT}>
                            {t('settings.preferences.detail')}
                        </p>
                    </div>

                    <div class="grid gap-4 sm:grid-cols-2">
                        <div class="space-y-1.5">
                            <label for="pref-layout" class={FIELD_LABEL}>
                                {t('settings.layout')}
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
                                {t('settings.mode')}
                            </label>
                            <Select
                                id="pref-mode"
                                value={mode()}
                                onChange={(event) => chooseMode(event.currentTarget.value)}
                            >
                                <For each={PLAYBACK_MODES}>
                                    {(choice) => (
                                        <option value={choice}>
                                            {t(`show.mode.${choice}.label` as MessageKey)}
                                        </option>
                                    )}
                                </For>
                            </Select>
                            <p class={HINT}>{t(`show.mode.${mode()}.description` as MessageKey)}</p>
                        </div>

                        <div class="space-y-1.5">
                            <label for="pref-rate" class={FIELD_LABEL}>
                                {t('settings.rate')}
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
                                {t('settings.defaultCamera')}
                            </label>
                            <Select
                                id="pref-camera"
                                value={defaultCamera() ?? ''}
                                onChange={(event) => chooseDefaultCamera(event.currentTarget.value)}
                            >
                                <option value="">{t('settings.noDefaultCamera')}</option>
                                <For each={selectableCameras()}>
                                    {(camera) => (
                                        <option value={camera.name}>{cameraLabel(camera)}</option>
                                    )}
                                </For>
                            </Select>
                        </div>

                        <div class="space-y-1.5">
                            <label for="pref-language" class={FIELD_LABEL}>
                                {t('settings.language')}
                            </label>
                            <Select
                                id="pref-language"
                                value={locale()}
                                onChange={(event) => chooseLanguage(event.currentTarget.value)}
                            >
                                <For each={LOCALES}>
                                    {(choice) => (
                                        <option value={choice}>
                                            {t(`settings.language.${choice}` as MessageKey)}
                                        </option>
                                    )}
                                </For>
                            </Select>
                            <p class={HINT}>{t('settings.language.detail')}</p>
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
                                {t('settings.muteByDefault')}
                                <span class="block text-xs text-fg-muted">
                                    {t('settings.muteByDefault.detail')}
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
                                {t('settings.hoverPreview')}
                                <span class="block text-xs text-warning">{hoverPreviewWarning()}</span>
                            </span>
                        </label>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <Button variant="secondary" size="sm" onClick={resetAll}>
                            {t('settings.reset')}
                        </Button>
                        <span class={HINT}>{t('settings.reset.defaults')}</span>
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
                <p class="text-sm font-medium text-warning">{t('settings.credentials.title')}</p>
                <p class="mt-1 text-xs text-fg-muted">
                    {t('settings.credentials.detail')}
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
                    message: t('settings.server.probeFailed', { status: response.status }),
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
                message: t('settings.server.probeUnsent'),
            });
        } finally {
            setProbing(false);
        }
    };

    return (
        <section class={`${SECTION} space-y-4`}>
            <div class="space-y-1">
                <h2 class={SECTION_TITLE}>{t('settings.server.title')}</h2>
                <p class={HINT}>
                    {t('settings.server.detail')}
                </p>
            </div>

            <form ref={form} method="post" action="/settings/server" class="space-y-4">
                <input type="hidden" name="_token" value={props.csrfToken} />

                <div class="space-y-1.5">
                    <label for="base_url" class={FIELD_LABEL}>
                        {t('settings.server.baseUrl')}
                    </label>
                    <Input
                        id="base_url"
                        name="base_url"
                        type="url"
                        required
                        placeholder={t('settings.server.baseUrlHint')}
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
                            {t('settings.server.username')}
                        </label>
                        <Input
                            id="username"
                            name="username"
                            autocomplete="username"
                            placeholder={t('settings.server.usernameHint')}
                            value={props.server?.username ?? ''}
                            invalid={Boolean(props.errors?.username)}
                        />
                    </div>

                    <div class="space-y-1.5">
                        <label for="password" class={FIELD_LABEL}>
                            {t('settings.server.password')}
                        </label>
                        <Input
                            id="password"
                            name="password"
                            type="password"
                            autocomplete="new-password"
                            placeholder={
                                props.server?.hasCredentials
                                    ? t('settings.server.passwordKeep')
                                    : t('settings.server.passwordHint')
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
                            {t('settings.server.tls')}
                        </label>
                        <Select
                            id="verify_tls"
                            name="verify_tls"
                            value={props.server?.verifyTls === false ? '0' : '1'}
                        >
                            <option value="1">{t('settings.server.tlsVerify')}</option>
                            <option value="0">{t('settings.server.tlsSelfSigned')}</option>
                        </Select>
                    </div>

                    <div class="space-y-1.5">
                        <label for="is_active" class={FIELD_LABEL}>
                            {t('settings.server.state')}
                        </label>
                        <Select
                            id="is_active"
                            name="is_active"
                            value={props.server?.isActive === false ? '0' : '1'}
                        >
                            <option value="1">{t('settings.server.stateActive')}</option>
                            <option value="0">{t('settings.server.stateInactive')}</option>
                        </Select>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <Button type="submit">{t('settings.server.save')}</Button>
                    <Button type="button" variant="secondary" disabled={probing()} onClick={() => void test()}>
                        {probing() ? t('settings.server.testing') : t('settings.server.test')}
                    </Button>
                    <span class={HINT}>{t('settings.server.testHint')}</span>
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
                                {result().ok ? t('settings.server.connected') : t('settings.server.failed')}
                            </Badge>
                            <span class="font-mono text-xs text-fg-muted">
                                {result().version ?? result().reason ?? t('settings.server.noAnswer')} ·{' '}
                                {formatUnit(result().latencyMs, 'millisecond')}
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
                <h2 class={SECTION_TITLE}>{t('settings.cameras.title')}</h2>
                <p class={HINT}>
                    {t('settings.cameras.detail')}
                </p>
            </div>

            <Show
                when={props.cameras.length > 0}
                fallback={
                    <p class={HINT}>
                        {t('settings.cameras.empty')}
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
                                        <span class={FIELD_LABEL}>{t('settings.cameras.camera')}</span>
                                        <span class="block font-mono text-sm text-fg">{camera.name}</span>
                                        <span class="text-2xs text-fg-subtle">
                                            {camera.width && camera.height
                                                ? `${camera.width}×${camera.height}`
                                                : t('settings.cameras.resolutionUnknown')}
                                        </span>
                                    </div>

                                    <div class="space-y-1.5">
                                        <label for={`friendly-${camera.id}`} class={FIELD_LABEL}>
                                            {t('settings.cameras.displayName')}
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
                                            {t('settings.cameras.visibility')}
                                        </label>
                                        <Select
                                            id={`enabled-${camera.id}`}
                                            name="enabled"
                                            value={camera.enabled ? '1' : '0'}
                                        >
                                            <option value="1">{t('settings.cameras.shown')}</option>
                                            <option value="0">{t('settings.cameras.hidden')}</option>
                                        </Select>
                                    </div>

                                    <Button type="submit" variant="secondary" size="sm">
                                        {t('settings.save')}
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
                <h2 class={SECTION_TITLE}>{t('settings.cache.title')}</h2>
                <p class={HINT}>
                    {t('settings.cache.detail')}
                </p>
            </div>

            <form method="post" action="/settings/cache" class="flex flex-wrap items-end gap-3">
                <input type="hidden" name="_token" value={props.csrfToken} />

                <div class="w-40 space-y-1.5">
                    <label for="retention_days" class={FIELD_LABEL}>
                        {t('settings.cache.days')}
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
                    {t('settings.cache.save')}
                </Button>

                <p class={`${HINT} w-full`}>
                    {t('settings.cache.allowed', {
                        min: props.cache.minDays,
                        max: props.cache.maxDays,
                        default: props.cache.defaultDays,
                    })}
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
                    <h2 class={SECTION_TITLE}>{t('settings.sync.title')}</h2>
                    <p class={HINT}>
                        {t('settings.sync.detail')}
                    </p>
                </div>

                <form method="post" action="/settings/sync">
                    <input type="hidden" name="_token" value={props.csrfToken} />
                    <Button type="submit" size="sm">
                        {t('settings.sync.now')}
                    </Button>
                </form>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <Badge tone={SYNC_TONE[props.sync.state]}>{t(SYNC_LABEL[props.sync.state])}</Badge>
                <span class="text-xs text-fg-muted">
                    {t('settings.sync.lastCycle', { age: formatAge(props.sync.lastSyncAgeSeconds) })}
                    <Show when={props.sync.stale}>
                        {' '}
                        {t('settings.sync.stale', {
                            age: formatAge(props.sync.staleAfterSeconds),
                        })}
                    </Show>
                </span>
            </div>

            <dl class="grid gap-3 text-xs sm:grid-cols-3">
                <div class="rounded-control border border-line bg-surface-raised px-3 py-2">
                    <dt class="text-fg-subtle">{t('settings.sync.syncedCameras')}</dt>
                    <dd class="text-sm font-medium text-fg">{props.sync.cached.syncedCameras}</dd>
                </div>
                <div class="rounded-control border border-line bg-surface-raised px-3 py-2">
                    <dt class="text-fg-subtle">{t('settings.sync.newestEvent')}</dt>
                    <dd class="text-sm font-medium text-fg">
                        {formatTime(props.sync.cached.newestEventAt)}
                    </dd>
                </div>
                <div class="rounded-control border border-line bg-surface-raised px-3 py-2">
                    <dt class="text-fg-subtle">{t('settings.sync.lastCycleLabel')}</dt>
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
                                        {server.ok ? t('settings.sync.healthy') : t('settings.sync.failing')}
                                    </Badge>
                                    <span class="font-medium text-fg">{server.server}</span>
                                    <span class="text-fg-muted">
                                        {t('settings.sync.rowsLabel', {
                                            count: server.lastRows,
                                            ms: server.lastDurationMs,
                                        })}
                                    </span>
                                    <Show when={server.degradedCameras.length > 0}>
                                        <span class="text-warning">
                                            {t('settings.sync.camerasFailed', {
                                                count: server.degradedCameras.length,
                                            })}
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
