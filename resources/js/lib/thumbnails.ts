/**
 * Thumbnail URLs and the grid's loading policy.
 *
 * Frigate's list response carries no thumbnail (`include_thumbnails` is deprecated), so the browser
 * asks for the image separately. Both media paths are built here, through the same-origin
 * `/frigate/` proxy: the client never composes a direct Frigate URL and never asks the Rust API to
 * re-stream media.
 */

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

export const HOVER_PREVIEW_WARNING =
    'Hover previews make the Frigate server run ffmpeg for every hovered card. Expect CPU load on ' +
    'the NVR — keep this off on weak hardware.';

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

/** True for the leading cards that should beat the rest of the grid to the network. */
export function hasPriority(index: number): boolean {
    return index >= 0 && index < PRIORITY_THUMBNAILS;
}
