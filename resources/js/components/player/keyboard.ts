/**
 * The review keyboard contract (PBI 019, IMPLEMENTATION_PLAN §7.7).
 *
 * One pure resolver maps a keydown to an action; `HlsPlayer` performs the player-local ones when
 * the player itself is focused and stops the event there, while `Events/Show` performs the same
 * actions page-wide and owns `[`/`]` navigation. Shortcuts are ignored inside form fields, as the
 * PBI requires, and holding a toggle key must not flap the state.
 */

/** `←/→` step. */
export const SEEK_STEP_SECONDS = 5;

/** `Shift+←/→` step. */
export const SEEK_STEP_SHIFT_SECONDS = 30;

/**
 * `,`/`.` step. The review contract has no frame-rate metadata, so one 30 fps frame is the
 * documented approximation; at worse it lands on the neighbouring decoded frame of a 25 fps clip.
 */
export const FRAME_STEP_SECONDS = 1 / 30;

/** `1–4`; `0.5×` stays available in the speed select. */
export const RATE_KEYS: Readonly<Record<string, number>> = {
    '1': 1,
    '2': 1.5,
    '3': 2,
    '4': 4,
};

export type Shortcut =
    | { kind: 'toggle-play' }
    | { kind: 'seek'; seconds: number }
    | { kind: 'step-frame'; direction: -1 | 1 }
    | { kind: 'previous-event' }
    | { kind: 'next-event' }
    | { kind: 'toggle-fullscreen' }
    | { kind: 'toggle-mute' }
    | { kind: 'set-rate'; rate: number };

/** The slice of `KeyboardEvent` the resolver reads, so a test needs no real DOM event. */
export type ShortcutEvent = {
    key: string;
    code?: string;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    repeat?: boolean;
    target?: EventTarget | null;
};

export function isTextEntry(target: EventTarget | null | undefined): boolean {
    if (!target || typeof (target as HTMLElement).tagName !== 'string') {
        return false;
    }

    const element = target as HTMLElement;
    const tag = element.tagName.toUpperCase();

    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return true;
    }

    return element.isContentEditable === true;
}

function rateForDigit(event: ShortcutEvent): number | null {
    const match = event.code?.match(/^Digit([1-4])$/) ?? event.key.match(/^([1-4])$/);

    return match ? RATE_KEYS[match[1]] : null;
}

/**
 * The action a keydown asks for, or `null` when it is not a review shortcut.
 *
 * `Ctrl`/`Meta`/`Alt` are reserved for the browser and the operating system; `Shift` only widens a
 * seek. Space and K both toggle playback, as the player did before this PBI.
 */
export function shortcutFor(event: ShortcutEvent): Shortcut | null {
    if (event.ctrlKey || event.metaKey || event.altKey || isTextEntry(event.target)) {
        return null;
    }

    const key = event.key;
    const lower = key.toLowerCase();

    if (key === ' ' || key === 'Spacebar' || lower === 'k') {
        return { kind: 'toggle-play' };
    }

    if (key === 'ArrowLeft') {
        return {
            kind: 'seek',
            seconds: -(event.shiftKey ? SEEK_STEP_SHIFT_SECONDS : SEEK_STEP_SECONDS),
        };
    }

    if (key === 'ArrowRight') {
        return {
            kind: 'seek',
            seconds: event.shiftKey ? SEEK_STEP_SHIFT_SECONDS : SEEK_STEP_SECONDS,
        };
    }

    if (key === '[') {
        return { kind: 'previous-event' };
    }

    if (key === ']') {
        return { kind: 'next-event' };
    }

    if (key === ',' || key === '.') {
        return { kind: 'step-frame', direction: key === ',' ? -1 : 1 };
    }

    if (lower === 'f') {
        return { kind: 'toggle-fullscreen' };
    }

    if (lower === 'm') {
        return { kind: 'toggle-mute' };
    }

    const rate = rateForDigit(event);

    return rate === null ? null : { kind: 'set-rate', rate };
}

/** Seeking and frame stepping are the only actions where holding the key is useful. */
export function allowsRepeat(shortcut: Shortcut): boolean {
    return shortcut.kind === 'seek' || shortcut.kind === 'step-frame';
}

/** Clamp a seek into the media element's range; a missing duration only clamps the lower edge. */
export function clampedSeek(current: number, delta: number, duration: number): number {
    const base = Number.isFinite(current) ? current : 0;
    const max =
        Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;

    return Math.min(max, Math.max(0, base + delta));
}

export type SeekableMedia = Pick<HTMLVideoElement, 'currentTime' | 'duration' | 'pause'>;

/** Move the playhead by `seconds` and return where it landed. */
export function seekMedia(media: SeekableMedia, seconds: number): number {
    const next = clampedSeek(media.currentTime, seconds, media.duration);

    media.currentTime = next;

    return next;
}

/** `,`/`.`: pause first, then move one frame, so the step is visible rather than swallowed by play. */
export function stepFrame(media: SeekableMedia, direction: -1 | 1): number {
    media.pause();

    return seekMedia(media, direction * FRAME_STEP_SECONDS);
}
