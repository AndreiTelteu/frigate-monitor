import type { JSX } from 'solid-js';

/**
 * The player's drawn icon set: one 24px grid, 1.75 stroke, round caps. Glyph characters (▶ 🔇 ⛶)
 * render differently on every phone, so the controls carry SVG instead.
 */
export type IconName =
    | 'play'
    | 'pause'
    | 'volume'
    | 'muted'
    | 'back10'
    | 'forward10'
    | 'pip'
    | 'fullscreen'
    | 'exitFullscreen'
    | 'chevronLeft'
    | 'chevronRight'
    | 'share'
    | 'download'
    | 'timeline'
    | 'check'
    | 'camera'
    | 'calendar'
    | 'moon'
    | 'close';

const PATHS: Record<IconName, () => JSX.Element> = {
    play: () => <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />,
    pause: () => (
        <>
            <rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
            <rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
        </>
    ),
    volume: () => (
        <>
            <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
            <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
        </>
    ),
    muted: () => (
        <>
            <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
            <path d="m16 9.5 5 5m0-5-5 5" />
        </>
    ),
    back10: () => (
        <>
            <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" />
            <path d="M4 4.5v4h4" />
            <path d="M10 10.5v4.5M13 10.5h2a1 1 0 0 1 1 1v2.5a1 1 0 0 1-1 1h-2z" stroke-width="1.5" />
        </>
    ),
    forward10: () => (
        <>
            <path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5" />
            <path d="M20 4.5v4h-4" />
            <path d="M10 10.5v4.5M13 10.5h2a1 1 0 0 1 1 1v2.5a1 1 0 0 1-1 1h-2z" stroke-width="1.5" />
        </>
    ),
    pip: () => (
        <>
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <rect x="12" y="11.5" width="7" height="5" rx="1" fill="currentColor" stroke="none" />
        </>
    ),
    fullscreen: () => <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
    exitFullscreen: () => <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
    chevronLeft: () => <path d="m14.5 6-6 6 6 6" />,
    chevronRight: () => <path d="m9.5 6 6 6-6 6" />,
    share: () => (
        <>
            <path d="M12 15V4M8 7.5 12 4l4 3.5" />
            <path d="M5 12v6.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5V12" />
        </>
    ),
    download: () => (
        <>
            <path d="M12 4v11M8 11.5l4 3.5 4-3.5" />
            <path d="M5 19.5h14" />
        </>
    ),
    timeline: () => (
        <>
            <path d="M3 12h18" />
            <path d="M7 8v8M12 5v14M17 9v6" />
        </>
    ),
    check: () => <path d="m5 12.5 4.5 4.5L19 7.5" />,
    camera: () => (
        <>
            <path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h2.2l1.3-2h7l1.3 2H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />
            <circle cx="12" cy="13" r="3.5" />
        </>
    ),
    calendar: () => (
        <>
            <rect x="4" y="5.5" width="16" height="14.5" rx="2" />
            <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
        </>
    ),
    close: () => <path d="m6 6 12 12M18 6 6 18" />,
    moon: () =><path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z" />,
};

export default function Icon(props: { name: IconName; class?: string }) {
    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            class={props.class ?? 'size-6'}
        >
            {PATHS[props.name]()}
        </svg>
    );
}
