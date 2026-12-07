/**
 * The app's i18n runtime: the current locale, the `t()` lookup, and every Intl formatter the UI
 * uses instead of a hardcoded locale.
 *
 * The locale lives in a module-level Solid signal, so `t()` and the formatters are reactive: a
 * component that renders `t('nav.events')` inside JSX re-renders when the language changes, with no
 * reload and no context provider to thread through every page. The choice is persisted in
 * `localStorage` under the same convention as the player and live preferences.
 *
 * Default is Romanian; English is the second language. `t()` also records any key it could not find
 * (in either catalog) so a test can prove the pages that were converted ask for nothing missing.
 */

import { createSignal } from 'solid-js';

import { CATALOGS, en, type Message, type MessageKey } from './messages';

export type { MessageKey };

export type Locale = keyof typeof CATALOGS;

export const LOCALES: readonly Locale[] = ['ro', 'en'];

export const DEFAULT_LOCALE: Locale = 'ro';

/** localStorage key, next to `frigate-monitor.player.*` and `frigate-monitor.cameras.*`. */
export const LOCALE_STORAGE_KEY = 'frigate-monitor.locale';

type PreferenceStorage = Pick<Storage, 'getItem'> | null | undefined;
type PreferenceWriter = Pick<Storage, 'setItem'> | null | undefined;

function browserStorage(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

/** A stored locale is a preference, never an error: an unknown value means the default. */
export function readStoredLocale(storage: PreferenceStorage): Locale {
    try {
        const raw = storage?.getItem(LOCALE_STORAGE_KEY)?.trim().toLowerCase();

        return raw === 'en' || raw === 'ro' ? raw : DEFAULT_LOCALE;
    } catch {
        return DEFAULT_LOCALE;
    }
}

function storeLocale(storage: PreferenceWriter, locale: Locale): void {
    try {
        storage?.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
        // Losing the preference is acceptable; the tab keeps the chosen language.
    }
}

const [localeSignal, setLocaleSignal] = createSignal<Locale>(readStoredLocale(browserStorage()));

/** The current locale as a reactive read: call it inside JSX or a memo to track the switch. */
export function locale(): Locale {
    return localeSignal();
}

/**
 * Change the language. With a `storage` argument the choice is persisted; without one it only
 * applies to this render tree (tests use that form).
 */
export function applyLocale(next: Locale, storage?: PreferenceWriter): void {
    if (!LOCALES.includes(next)) {
        return;
    }

    setLocaleSignal(next);

    if (storage !== undefined) {
        storeLocale(storage, next);
    }
}

/** Persist and apply, using this browser's storage. The switch's entry point. */
export function chooseLocale(next: Locale): void {
    applyLocale(next, browserStorage());
}

const missing = new Set<string>();

/** Keys `t()` could not resolve since the last reset. A test asserts this stays empty. */
export function missingKeys(): string[] {
    return [...missing].sort();
}

export function resetMissingKeys(): void {
    missing.clear();
}

/**
 * `Intl.PluralRules` per locale: Romanian has `one` (1), `few` (0, 2–19) and `other` (20+), which is
 * exactly why the components never hand-roll `count === 1`.
 */
const pluralRules = new Map<Locale, Intl.PluralRules>();

export function pluralCategory(count: number, at: Locale = locale()): Intl.LDMLPluralRule {
    let rules = pluralRules.get(at);

    if (!rules) {
        rules = new Intl.PluralRules(at);
        pluralRules.set(at, rules);
    }

    return rules.select(count);
}

function lookup(key: string): Message | undefined {
    const catalog = CATALOGS[locale()] as Record<string, Message | undefined>;

    return catalog[key] ?? (en as Record<string, Message | undefined>)[key];
}

export type MessageParams = Record<string, string | number | null | undefined>;

function messageText(entry: Message, params: MessageParams): string {
    if (typeof entry === 'string') {
        return entry;
    }

    const count = typeof params.count === 'number' ? params.count : 0;
    const category = pluralCategory(count);
    const forms = entry as Partial<Record<string, string>>;

    return forms[category] ?? entry.other;
}

function substitute(template: string, params: MessageParams): string {
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
        const value = params[name];

        if (value === undefined || value === null) {
            return match;
        }

        return typeof value === 'number' ? formatNumber(value) : value;
    });
}

/** The translated message for `key`, with `{name}` placeholders filled in. */
export function t(key: MessageKey, params: MessageParams = {}): string {
    const entry = lookup(key);

    if (entry === undefined) {
        missing.add(key);
        return key;
    }

    return substitute(messageText(entry, params), params);
}

// --- Intl formatters -------------------------------------------------------------------------

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function numberFormat(options: Intl.NumberFormatOptions): Intl.NumberFormat {
    const key = `${locale()}|${JSON.stringify(options)}`;
    let format = numberFormats.get(key);

    if (!format) {
        format = new Intl.NumberFormat(locale(), options);
        numberFormats.set(key, format);
    }

    return format;
}

function dateFormat(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    const key = `${locale()}|${JSON.stringify(options)}`;
    let format = dateFormats.get(key);

    if (!format) {
        format = new Intl.DateTimeFormat(locale(), options);
        dateFormats.set(key, format);
    }

    return format;
}

/** A number in the current locale; `digits` fixes the fraction length when a caller needs it. */
export function formatNumber(
    value: number,
    digits?: { minimum?: number; maximum?: number },
): string {
    locale();

    return numberFormat({
        minimumFractionDigits: digits?.minimum,
        maximumFractionDigits: digits?.maximum ?? 3,
    }).format(value);
}

/** `epoch` (seconds) → a date and time in the browser's timezone. */
export function formatMoment(epoch: number): string {
    locale();

    return dateFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(new Date(epoch * 1000));
}

/**
 * "Azi, 13:18" / "Ieri, 20:41" / "3 dec., 09:05": the way a person says when something happened.
 * `now` is a seam for tests.
 */
export function formatFriendlyMoment(epoch: number, now: Date = new Date()): string {
    locale();

    const moment = new Date(epoch * 1000);
    const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const daysAgo = Math.round((dayStart(now) - dayStart(moment)) / 86_400_000);
    const time = formatHour(epoch);

    if (daysAgo === 0) {
        return t('time.dayAt', { day: t('time.today'), time });
    }

    if (daysAgo === 1) {
        return t('time.dayAt', { day: t('time.yesterday'), time });
    }

    const day = dateFormat({ day: 'numeric', month: 'short' }).format(moment);

    return t('time.dayAt', { day, time });
}

/** "Azi" / "Ieri" / "luni, 7 decembrie": the heading of a day group. */
export function formatFriendlyDay(epoch: number, now: Date = new Date()): string {
    locale();

    const moment = new Date(epoch * 1000);
    const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const daysAgo = Math.round((dayStart(now) - dayStart(moment)) / 86_400_000);

    if (daysAgo === 0) {
        return t('time.today');
    }

    if (daysAgo === 1) {
        return t('time.yesterday');
    }

    return dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(moment);
}

/** Same, with seconds: used where two moments of the same event must be distinguishable. */
export function formatMomentFull(epoch: number): string {
    locale();

    return dateFormat({ dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(epoch * 1000));
}

/** A date without a time. */
export function formatDate(epoch: number): string {
    locale();

    return dateFormat({ dateStyle: 'medium' }).format(new Date(epoch * 1000));
}

/** `HH:MM:SS` in the browser's timezone, from epoch seconds. */
export function formatClock(epoch: number): string {
    locale();

    return dateFormat({
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    }).format(new Date(epoch * 1000));
}

/** `HH:MM` in the browser's timezone, for the ruler. */
export function formatHour(epoch: number): string {
    locale();

    return dateFormat({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
        new Date(epoch * 1000),
    );
}

/** The hour number alone, for the hour strip. */
export function formatHourNumber(epoch: number): string {
    locale();

    return dateFormat({ hour: 'numeric', hourCycle: 'h23' }).format(new Date(epoch * 1000));
}

/** The day label (weekday, day, month, year) in the browser's timezone. */
export function formatDay(epoch: number): string {
    locale();

    return dateFormat({
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
    }).format(new Date(epoch * 1000));
}

const UNIT_KEYS = {
    second: 'time.seconds',
    minute: 'time.minutes',
    hour: 'time.hours',
    day: 'time.days',
    millisecond: 'time.milliseconds',
} as const;

export type TimeUnit = keyof typeof UNIT_KEYS;

/** One duration unit, with its number formatted for the locale: `45 s`, `1,5 s`, `2 z`. */
export function formatUnit(value: number, unit: TimeUnit, fractionDigits = 0): string {
    const digits =
        fractionDigits > 0
            ? { minimum: fractionDigits, maximum: fractionDigits }
            : { maximum: 0 };

    return t(UNIT_KEYS[unit], { value: formatNumber(value, digits) });
}

/** `45 s`, `1 min 5 s`, `2 h 10 min`: whole seconds, at the precision a reviewer needs. */
export function formatDuration(seconds: number): string {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;

    if (hours > 0) {
        return `${formatUnit(hours, 'hour')} ${formatUnit(minutes, 'minute')}`;
    }

    if (minutes > 0) {
        return `${formatUnit(minutes, 'minute')} ${formatUnit(rest, 'second')}`;
    }

    return formatUnit(rest, 'second');
}
