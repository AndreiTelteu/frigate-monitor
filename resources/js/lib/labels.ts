/**
 * The single source of truth for object-label colour usage.
 *
 * Frigate labels (`person`, `car`, `dog`, ...) map to the `--color-label-*` design
 * tokens declared in resources/css/app.css. Timeline and grid code must import these
 * helpers instead of keeping their own colour maps, so a label looks the same
 * everywhere and unknown labels degrade to one neutral colour.
 */

export type LabelStyle = {
    color: string;
    backgroundColor: string;
    borderColor: string;
};

const LABEL_TOKENS = {
    person: '--color-label-person',
    car: '--color-label-car',
    truck: '--color-label-truck',
    motorcycle: '--color-label-motorcycle',
    bicycle: '--color-label-bicycle',
    bus: '--color-label-bus',
    dog: '--color-label-dog',
    cat: '--color-label-cat',
    bird: '--color-label-bird',
    horse: '--color-label-horse',
    package: '--color-label-package',
    face: '--color-label-face',
    license_plate: '--color-label-license_plate',
} as const satisfies Record<string, `--color-label-${string}`>;

export type KnownLabel = keyof typeof LABEL_TOKENS;

export const KNOWN_LABELS = Object.keys(LABEL_TOKENS) as KnownLabel[];

const FALLBACK_TOKEN = '--color-label-other';

/** Frigate carries labels like `license_plate`, so normalise spaces and dashes. */
export function normalizeLabel(label: string): string {
    return label.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

export function isKnownLabel(label: string): label is KnownLabel {
    return normalizeLabel(label) in LABEL_TOKENS;
}

/** The CSS custom-property name for a label, falling back to the neutral token. */
export function labelToken(label: string): string {
    const key = normalizeLabel(label);
    return key in LABEL_TOKENS ? LABEL_TOKENS[key as KnownLabel] : FALLBACK_TOKEN;
}

/** `var(--color-label-*)` for the given label. */
export function labelColor(label: string): string {
    return `var(${labelToken(label)})`;
}

/** Ready-to-spread inline style for a label badge or timeline marker. */
export function labelStyle(label: string): LabelStyle {
    const color = labelColor(label);

    return {
        color,
        backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`,
        borderColor: `color-mix(in srgb, ${color} 42%, transparent)`,
    };
}

/** Human label for display: `license_plate` -> `license plate`. */
export function labelDisplayName(label: string): string {
    return normalizeLabel(label).replace(/_/g, ' ');
}
