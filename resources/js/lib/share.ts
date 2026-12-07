/**
 * Deep links and file names for leaving the app.
 *
 * The share link carries the playhead, so the recipient opens the same moment, not just the event.
 * It stays a same-origin `/events/...` URL: no token, no Frigate URL, and the app session (not a
 * Frigate account) is what authorizes the page.
 *
 * The clip name is built here because the clip itself is served by the Frigate proxy, whose
 * `Content-Disposition` the browser ignores when an anchor has a `download` name. A camera name is
 * untrusted input for a file name, so it is reduced to ASCII letters, digits, `-` and `_`.
 */

/** Every character that is not safe in a file name on Windows, macOS or Linux. */
const UNSAFE_FILE_CHARS = /[^A-Za-z0-9_-]/g;

/** Long enough for a camera name, short enough for the timestamp and extension to fit. */
const MAX_STEM_CHARS = 80;

/** A stem that cannot contain `/`, `\`, `..`, quotes or control characters. */
export function safeFileStem(raw: string, fallback = 'event'): string {
    const stem = raw.slice(0, MAX_STEM_CHARS).replace(UNSAFE_FILE_CHARS, '_');

    return stem.replaceAll('_', '').length > 0 ? stem : fallback;
}

/** The name a downloaded clip gets: `<camera>_<epoch>.mp4`. */
export function clipFileName(camera: string, startTime: number): string {
    const stamp = Number.isFinite(startTime) ? Math.floor(startTime) : 0;

    return `${safeFileStem(camera, 'camera')}_${stamp}.mp4`;
}

/** A share URL for `eventId`, opening at wall-clock `at` (epoch seconds). */
export function shareUrl(eventId: string, at: number): string {
    const params = new URLSearchParams();
    const position = Number.isFinite(at) ? Math.floor(at) : null;

    if (position !== null) {
        params.set('at', String(position));
    }

    params.set('event', eventId);

    return `/events/${encodeURIComponent(eventId)}?${params.toString()}`;
}

export type SharedPosition = {
    /** `null` when the URL has no usable `event` parameter. */
    eventId: string | null;
    /** Epoch seconds, or `null` when `at` is missing or not a positive finite number. */
    at: number | null;
};

/** Read back what [`shareUrl`] wrote; anything malformed is ignored instead of trusted. */
export function sharedPosition(url: string): SharedPosition {
    const query = url.split('#')[0].split('?')[1] ?? '';
    const params = new URLSearchParams(query);
    const eventId = params.get('event');
    const rawAt = params.get('at');
    const at = rawAt === null ? Number.NaN : Number(rawAt);

    return {
        eventId: eventId !== null && eventId !== '' ? eventId : null,
        at: Number.isFinite(at) && at > 0 ? Math.floor(at) : null,
    };
}
