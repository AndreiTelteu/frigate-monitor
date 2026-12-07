/**
 * Settings page preferences, persisted in `localStorage`.
 *
 * The live layout and the player mode/rate already have their own modules and storage keys; this
 * module reads and writes **those same keys** rather than inventing a second copy. A choice made on
 * `/settings` therefore reaches `Live/Index` and `Events/Show` unchanged, and an older page that
 * still writes the key directly stays compatible.
 *
 * A blocked or missing storage (private mode, embedded web views) is a missing preference, never an
 * error: every reader falls back to the documented default and every writer drops the value.
 */

import {
    LIVE_LAYOUTS,
    LIVE_LAYOUT_STORAGE_KEY,
    parseLayout,
    readStoredLayout,
    storeLayout,
    type LiveLayout,
} from './live';
import {
    MODE_INFO,
    PLAYBACK_MODES,
    PLAYBACK_MODE_STORAGE_KEY,
    PLAYBACK_RATES,
    PLAYBACK_RATE_STORAGE_KEY,
    clampPlaybackRate,
    parsePlaybackMode,
    readStoredMode,
    readStoredRate,
    storeMode,
    storeRate,
    type PlaybackMode,
} from '../components/player/modes';

export { LIVE_LAYOUTS, MODE_INFO, PLAYBACK_MODES, PLAYBACK_RATES };
export type { LiveLayout, PlaybackMode };

/** One audio lane on every page that plays video; events start muted by design. */
export const MUTED_STORAGE_KEY = 'frigate-monitor.player.muted';

/** The camera a page opens with when it does not name one. */
export const DEFAULT_CAMERA_STORAGE_KEY = 'frigate-monitor.camera.default';

/** PBI 012's hover previews, off until the household opts in on `/settings`. */
export const HOVER_PREVIEW_STORAGE_KEY = 'frigate-monitor.thumbnails.hoverPreview';

export const DEFAULT_MUTED = false;
export const DEFAULT_HOVER_PREVIEW = false;
export const DEFAULT_PLAYBACK_RATE = 1;

export type Preferences = {
    layout: LiveLayout;
    mode: PlaybackMode;
    rate: number;
    muted: boolean;
    defaultCamera: string | null;
    hoverPreview: boolean;
};

export type PreferenceStorage =
    | Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
    | null
    | undefined;

function readFlag(storage: Pick<Storage, 'getItem'> | null | undefined, key: string, fallback: boolean): boolean {
    try {
        const raw = storage?.getItem(key)?.trim().toLowerCase();

        if (raw === undefined || raw === null || raw === '') {
            return fallback;
        }

        return raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes';
    } catch {
        return fallback;
    }
}

function writeFlag(storage: Pick<Storage, 'setItem'> | null | undefined, key: string, value: boolean): void {
    try {
        storage?.setItem(key, value ? '1' : '0');
    } catch {
        // Losing the preference is acceptable; the session keeps the chosen value.
    }
}

function readText(storage: Pick<Storage, 'getItem'> | null | undefined, key: string): string | null {
    try {
        const value = storage?.getItem(key)?.trim();

        return value === undefined || value === null || value === '' ? null : value;
    } catch {
        return null;
    }
}

function writeText(storage: Pick<Storage, 'setItem'> | null | undefined, key: string, value: string): void {
    try {
        storage?.setItem(key, value);
    } catch {
        // Same as writeFlag.
    }
}

export function parseMuted(value: unknown): boolean {
    if (typeof value === 'boolean') {
        return value;
    }

    return typeof value === 'string' && ['1', 'true', 'on', 'yes'].includes(value.trim().toLowerCase());
}

export function readMuted(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
    return readFlag(storage, MUTED_STORAGE_KEY, DEFAULT_MUTED);
}

export function storeMuted(storage: Pick<Storage, 'setItem'> | null | undefined, muted: boolean): void {
    writeFlag(storage, MUTED_STORAGE_KEY, muted);
}

export function readHoverPreview(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
    return readFlag(storage, HOVER_PREVIEW_STORAGE_KEY, DEFAULT_HOVER_PREVIEW);
}

export function storeHoverPreview(
    storage: Pick<Storage, 'setItem'> | null | undefined,
    enabled: boolean,
): void {
    writeFlag(storage, HOVER_PREVIEW_STORAGE_KEY, enabled);
}

/**
 * A stored camera only counts while it still exists: a camera removed from Frigate must not keep
 * sending the grid to a tile that can never start.
 */
export function parseDefaultCamera(value: unknown, cameras: readonly string[]): string | null {
    if (typeof value !== 'string' || value.trim() === '') {
        return null;
    }

    const name = value.trim();

    return cameras.includes(name) ? name : null;
}

export function readDefaultCamera(
    storage: Pick<Storage, 'getItem'> | null | undefined,
    cameras: readonly string[],
): string | null {
    return parseDefaultCamera(readText(storage, DEFAULT_CAMERA_STORAGE_KEY), cameras);
}

export function storeDefaultCamera(
    storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
    camera: string | null,
): void {
    if (camera === null || camera.trim() === '') {
        forget(storage, DEFAULT_CAMERA_STORAGE_KEY);
        return;
    }

    writeText(storage, DEFAULT_CAMERA_STORAGE_KEY, camera.trim());
}

/** The layout as `Live/Index` reads it; a stale value from an older build falls back to `2x2`. */
export function storeLayoutPreference(
    storage: Pick<Storage, 'setItem'> | null | undefined,
    layout: LiveLayout,
): void {
    storeLayout(storage, parseLayout(layout));
}

export function storeModePreference(
    storage: Pick<Storage, 'setItem'> | null | undefined,
    mode: PlaybackMode,
): void {
    storeMode(storage, parsePlaybackMode(mode));
}

/** The rate is clamped to what `video.playbackRate` accepts for VOD (0.5–4). */
export function storeRatePreference(storage: Pick<Storage, 'setItem'> | null | undefined, rate: number): void {
    storeRate(storage, clampPlaybackRate(rate));
}

export function readPreferences(
    storage: PreferenceStorage,
    cameras: readonly string[] = [],
): Preferences {
    return {
        layout: readStoredLayout(storage),
        mode: readStoredMode(storage),
        rate: readStoredRate(storage),
        muted: readMuted(storage),
        defaultCamera: readDefaultCamera(storage, cameras),
        hoverPreview: readHoverPreview(storage),
    };
}

/** Back to the documented defaults: live 2×2, review mode, 1×, muted, no default camera, no GIFs. */
export function resetPreferences(storage: Pick<Storage, 'removeItem'> | null | undefined): void {
    for (const key of [
        LIVE_LAYOUT_STORAGE_KEY,
        PLAYBACK_MODE_STORAGE_KEY,
        PLAYBACK_RATE_STORAGE_KEY,
        MUTED_STORAGE_KEY,
        DEFAULT_CAMERA_STORAGE_KEY,
        HOVER_PREVIEW_STORAGE_KEY,
    ]) {
        forget(storage, key);
    }
}

function forget(storage: Pick<Storage, 'removeItem'> | null | undefined, key: string): void {
    try {
        storage?.removeItem(key);
    } catch {
        // Removing a preference that cannot be read back is harmless.
    }
}
