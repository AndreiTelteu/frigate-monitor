/**
 * The i18n contract: both catalogs carry exactly the same keys, every key a converted component
 * asks for exists, Romanian pluralises correctly, and switching language re-renders dates without a
 * reload.
 */

import { render, screen } from '@solidjs/testing-library';
import { createComponent } from 'solid-js';
import { describe, expect, it } from 'vitest';

import TimelineView, { type TimelinePageProps } from '../pages/Timeline/TimelineView';
import LiveGrid, { type LivePageProps } from '../pages/Live/LiveGrid';
import {
    DEFAULT_LOCALE,
    LOCALE_STORAGE_KEY,
    LOCALES,
    applyLocale,
    formatMoment,
    locale,
    missingKeys,
    readStoredLocale,
    resetMissingKeys,
    t,
} from './index';
import { CATALOGS, type Message } from './messages';

function allKeys(catalog: Record<string, Message>): string[] {
    return Object.keys(catalog).sort();
}

/** Literal keys passed to `t('…')` anywhere under resources/js, read straight from the sources. */
function usedLiteralKeys(): string[] {
    const sources = import.meta.glob('../**/*.{ts,tsx}', {
        query: '?raw',
        import: 'default',
        eager: true,
    }) as Record<string, string>;

    const keys = new Set<string>();

    for (const source of Object.values(sources)) {
        for (const match of source.matchAll(/\bt\('([a-z0-9_.]+)'/g)) {
            keys.add(match[1]);
        }
    }

    return [...keys].sort();
}

const TIMELINE: TimelinePageProps = {
    camera: 'curte',
    day: '2026-12-07',
    coverage: {
        range: { start: 1_000_000, end: 1_086_400 },
        spans: [{ start_time: 1_000_000, end_time: 1_003_600, streams: ['main'] }],
        unavailable: [],
    },
    markers: [{ id: 'event-1', start_time: 1_000_060, end_time: 1_000_105, label: 'person' }],
    recordingsSummary: ['2026-12-07'],
    cameras: [{ name: 'curte', friendlyName: 'Curte' }],
    selectedEvent: null,
    error: null,
};

const LIVE: LivePageProps = {
    cameras: [{ name: 'curte', friendlyName: 'Curte' }],
    streams: { curte: { main: 'curte', sub: null } },
    codecs: {},
    layout: '2x2',
    latencyMode: 'mse',
    go2rtcStatus: { ok: false, message: 'down' },
};

describe('catalog parity', () => {
    it('has exactly the same keys in Romanian and English', () => {
        expect(allKeys(CATALOGS.ro as Record<string, Message>)).toEqual(
            allKeys(CATALOGS.en as Record<string, Message>),
        );
    });

    it('fills every key in both languages, with every plural form Romanian can select', () => {
        for (const code of LOCALES) {
            const catalog = CATALOGS[code] as Record<string, Message>;

            for (const [key, entry] of Object.entries(catalog)) {
                if (typeof entry === 'string') {
                    expect(entry.trim(), `${code}:${key}`).not.toBe('');
                    continue;
                }

                expect(entry.one.trim(), `${code}:${key}.one`).not.toBe('');
                expect(entry.other.trim(), `${code}:${key}.other`).not.toBe('');

                if (code === 'ro') {
                    expect(entry.few, `ro:${key} needs Romanian's "few" form`).toBeTruthy();
                }
            }
        }
    });

    it('defaults to Romanian and remembers a stored choice', () => {
        expect(DEFAULT_LOCALE).toBe('ro');
        expect(readStoredLocale(null)).toBe('ro');
        expect(readStoredLocale({ getItem: () => 'en' })).toBe('en');
        expect(readStoredLocale({ getItem: () => 'klingon' })).toBe('ro');
        expect(
            readStoredLocale({
                getItem: () => {
                    throw new Error('blocked');
                },
            }),
        ).toBe('ro');
    });
});

describe('runtime coverage', () => {
    it('never asks for a key the catalogs do not have', () => {
        const missing = usedLiteralKeys().filter(
            (key) => !(key in CATALOGS.en) || !(key in CATALOGS.ro),
        );

        expect(missing).toEqual([]);
    });

    it('renders the timeline and the live grid without a missing translation', () => {
        resetMissingKeys();

        render(() => createComponent(TimelineView, TIMELINE));
        render(() => createComponent(LiveGrid, LIVE));

        expect(missingKeys()).toEqual([]);
    });

    it('reports a key it cannot find instead of throwing', () => {
        resetMissingKeys();

        // A dynamic key is the one shape the source scan cannot check; `t` records the miss.
        expect(t('nope.not.a.key' as never)).toBe('nope.not.a.key');
        expect(missingKeys()).toEqual(['nope.not.a.key']);
    });
});

describe('Romanian plurals', () => {
    it('selects one, few and other with Intl.PluralRules', () => {
        applyLocale('ro');

        expect(t('timeline.events', { count: 1 })).toBe('1 eveniment');
        expect(t('timeline.events', { count: 2 })).toBe('2 evenimente');
        expect(t('timeline.events', { count: 19 })).toBe('19 evenimente');
        expect(t('timeline.events', { count: 20 })).toBe('20 de evenimente');
        expect(t('timeline.events', { count: 101 })).toBe('101 evenimente');

        applyLocale('en');

        expect(t('timeline.events', { count: 1 })).toBe('1 event');
        expect(t('timeline.events', { count: 2 })).toBe('2 events');
    });
});

function Sample() {
    return (
        <div>
            <span data-testid="moment">{formatMoment(1_796_379_544.7)}</span>
            <span data-testid="count">{t('timeline.events', { count: 2 })}</span>
        </div>
    );
}

describe('the language switch', () => {
    it('re-renders without a reload and reformats dates with Intl', () => {
        applyLocale('en');

        render(() => <Sample />);

        const englishMoment = screen.getByTestId('moment').textContent ?? '';
        const englishCount = screen.getByTestId('count').textContent;

        expect(englishCount).toBe('2 events');
        expect(englishMoment).toContain('2026');

        // No new render call, no reload: flipping the locale signal must update the same DOM.
        applyLocale('ro');

        expect(locale()).toBe('ro');
        expect(screen.getByTestId('count').textContent).toBe('2 evenimente');

        const romanianMoment = screen.getByTestId('moment').textContent ?? '';

        expect(romanianMoment).toContain('2026');
        expect(romanianMoment).not.toBe(englishMoment);
        // Romanian abbreviates months differently from English for this date.
        expect(romanianMoment.toLowerCase()).toContain('dec');
    });

    it('persists the choice under the same preference convention as the player', () => {
        const data = new Map<string, string>();
        const storage = {
            getItem: (key: string) => data.get(key) ?? null,
            setItem: (key: string, value: string) => {
                data.set(key, value);
            },
        };

        applyLocale('en', storage);

        expect(data.get(LOCALE_STORAGE_KEY)).toBe('en');
        expect(readStoredLocale(storage)).toBe('en');

        applyLocale('ro');
    });
});
