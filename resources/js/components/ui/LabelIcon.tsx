import { Show, type JSX } from 'solid-js';

import { normalizeLabel } from '../../lib/labels';

type Glyph = 'person' | 'car' | 'bus' | 'bike' | 'paw' | 'package' | 'face' | 'plate' | 'other';

const GLYPH_FOR: Record<string, Glyph> = {
    person: 'person',
    car: 'car',
    truck: 'bus',
    bus: 'bus',
    motorcycle: 'bike',
    bicycle: 'bike',
    dog: 'paw',
    cat: 'paw',
    bird: 'paw',
    horse: 'paw',
    package: 'package',
    face: 'face',
    license_plate: 'plate',
};

const DRAW: Record<Glyph, () => JSX.Element> = {
    person: () => (
        <>
            <circle cx="12" cy="7.5" r="3.5" />
            <path d="M5 20c0-3.9 3.1-6.5 7-6.5s7 2.6 7 6.5" />
        </>
    ),
    car: () => (
        <>
            <path d="M5 16.5v-4l1.8-4.8a1.5 1.5 0 0 1 1.4-1h7.6a1.5 1.5 0 0 1 1.4 1l1.8 4.8v4z" />
            <path d="M5 12.5h14" />
            <circle cx="8" cy="18.5" r="1.4" />
            <circle cx="16" cy="18.5" r="1.4" />
        </>
    ),
    bus: () => (
        <>
            <rect x="4" y="4" width="16" height="13" rx="2" />
            <path d="M4 11h16" />
            <circle cx="8" cy="19.5" r="1.3" />
            <circle cx="16" cy="19.5" r="1.3" />
        </>
    ),
    bike: () => (
        <>
            <circle cx="6" cy="16" r="3.5" />
            <circle cx="18" cy="16" r="3.5" />
            <path d="m6 16 4-7h5l3 7M10 9 13 16" />
        </>
    ),
    paw: () => (
        <>
            <path d="M12 12.5c-2.5 0-4.5 2-4.5 4 0 1.7 1.4 2.5 2.7 2.5.8 0 1.2-.3 1.8-.3s1 .3 1.8.3c1.3 0 2.7-.8 2.7-2.5 0-2-2-4-4.5-4z" />
            <circle cx="6.5" cy="10" r="1.5" />
            <circle cx="9.5" cy="6.5" r="1.5" />
            <circle cx="14.5" cy="6.5" r="1.5" />
            <circle cx="17.5" cy="10" r="1.5" />
        </>
    ),
    package: () => (
        <>
            <path d="M12 3 4 7v10l8 4 8-4V7z" />
            <path d="m4 7 8 4 8-4M12 11v10" />
        </>
    ),
    face: () => (
        <>
            <circle cx="12" cy="12" r="8.5" />
            <path d="M9 10v1M15 10v1M8.8 14.5c.8 1.2 1.9 1.8 3.2 1.8s2.4-.6 3.2-1.8" />
        </>
    ),
    plate: () => (
        <>
            <rect x="3" y="7.5" width="18" height="9" rx="2" />
            <path d="M7 12h2M11 12h2M15 12h2" />
        </>
    ),
    other: () => (
        <>
            <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
            <circle cx="12" cy="12" r="2.8" />
        </>
    ),
};

/** What the detection was, drawn: the same glyph on the events list, the timeline and the player. */
export default function LabelIcon(props: { label: string; class?: string }) {
    const glyph = (): Glyph => GLYPH_FOR[normalizeLabel(props.label)] ?? 'other';

    return (
        <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            class={props.class ?? 'size-5'}
        >
            <Show when={glyph()} keyed>
                {(name) => DRAW[name]()}
            </Show>
        </svg>
    );
}
