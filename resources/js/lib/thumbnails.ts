/**
 * Thumbnail URLs and the grid's loading policy.
 *
 * Frigate's list response carries no thumbnail (`include_thumbnails` is deprecated), so the browser
 * asks for the image separately. Both media paths are built here, through the same-origin
 * `/frigate/` proxy: the client never composes a direct Frigate URL and never asks the Rust API to
 * re-stream media.
 */

import { t } from '../i18n';

const PROXY_PREFIX = '/frigate';

/** Cards above the fold: these load eagerly with high fetch priority, everything else is lazy. */
export const PRIORITY_THUMBNAILS = 4;

/** A mouse crossing the grid must not start a transcode, so the preview waits for a real hover. */
export const HOVER_PREVIEW_DELAY_MS = 400;

/**
 * Hover previews are **off** and no page turns them on yet: Frigate renders `preview.gif` on demand
 * with ffmpeg, so every hover costs NVR CPU. PBI 025 (Settings) is the PBI that replaces this
 * constant with a persisted preference.
 */
export const HOVER_PREVIEW_ENABLED: boolean = false;

/** The cost of the opt-in, translated at render time (the catalog owns the words). */
export function hoverPreviewWarning(): string {
    return t('settings.hoverPreview.warning');
}

/** An event id is a single path segment; empty means "no thumbnail", not a broken URL. */
function mediaUrl(eventId: string, file: string): string {
    const id = eventId.trim();

    if (id === '') {
        return '';
    }

    return `${PROXY_PREFIX}/api/events/${encodeURIComponent(id)}/${file}`;
}

/** `/frigate/api/events/{id}/thumbnail.webp` — the only thumbnail URL the UI uses. */
export function thumbnailUrl(eventId: string): string {
    return mediaUrl(eventId, 'thumbnail.webp');
}

/** `/frigate/api/events/{id}/preview.gif` — only requested while hover previews are enabled. */
export function previewUrl(eventId: string): string {
    return mediaUrl(eventId, 'preview.gif');
}

/**
 * The thumbnail of an event that is still running, cache-busted by `tick`.
 *
 * Frigate rewrites an in-progress event's thumbnail as the detection continues, and it answers
 * with a long-lived cache header, so the plain URL would keep showing the first frame. `tick` is
 * any changing number (`events-store.ts` bumps one every 15 s); Frigate ignores the parameter.
 */
export function liveThumbnailUrl(eventId: string, tick: number): string {
    const url = thumbnailUrl(eventId);

    if (url === '') {
        return '';
    }

    const stamp = Number.isFinite(tick) ? Math.max(0, Math.floor(tick)) : 0;

    return `${url}?ts=${stamp}`;
}

/** True for the leading cards that should beat the rest of the grid to the network. */
export function hasPriority(index: number): boolean {
    return index >= 0 && index < PRIORITY_THUMBNAILS;
}
