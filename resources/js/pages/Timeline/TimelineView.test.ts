import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createComponent } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';

import TimelineView, { type TimelinePageProps } from './TimelineView';
import type { DayRange } from './timeline';

const DAY: DayRange = { start: 1_000_000, end: 1_000_000 + 86_400 };

const CAMERAS = [
    { name: 'curte', friendlyName: 'Curte' },
    { name: 'garden', friendlyName: null },
];

function props(overrides: Partial<TimelinePageProps> = {}): TimelinePageProps {
    return {
        camera: 'curte',
        day: '2026-12-07',
        coverage: { range: DAY, spans: [], unavailable: [{ start_time: DAY.start, end_time: DAY.end }] },
        markers: [],
        recordingsSummary: ['2026-12-07'],
        cameras: CAMERAS,
        selectedEvent: null,
        error: null,
        ...overrides,
    };
}

function mount(overrides: Partial<TimelinePageProps> = {}) {
    return render(() => createComponent(TimelineView, props(overrides)));
}

describe('TimelineView', () => {
    it('renders the empty state instead of a day list for an empty day', () => {
        const { container } = mount();

        expect(screen.getByText('No recordings on this day')).toBeTruthy();
        expect(screen.queryByRole('group', { name: /recordings timeline/i })).toBeNull();
        expect(container.querySelector('[data-gap]')).toBeNull();
        expect(container.querySelector('[data-marker]')).toBeNull();
    });

    it('explains an upstream failure without drawing an empty timeline', () => {
        mount({ error: 'connect timeout' });

        expect(screen.getByText('This day could not be loaded')).toBeTruthy();
        expect(
            screen.getByText('The NVR did not answer for 2026-12-07: connect timeout'),
        ).toBeTruthy();
        expect(screen.queryByRole('group', { name: /recordings timeline/i })).toBeNull();
    });

    it('lists the hour that had an event, with the event as a labelled link', () => {
        const { container } = mount({
            coverage: {
                range: DAY,
                spans: [{ start_time: DAY.start, end_time: DAY.start + 3_600, streams: ['main'] }],
                unavailable: [{ start_time: DAY.start + 3_600, end_time: DAY.end }],
            },
            markers: [
                {
                    id: 'event-1',
                    start_time: DAY.start + 60,
                    end_time: DAY.start + 105,
                    label: 'person',
                },
            ],
        });

        expect(screen.getByRole('group', { name: /recordings timeline/i })).toBeTruthy();
        expect(container.querySelectorAll('[data-hour-row]')).toHaveLength(1);
        // Recording coverage and gaps are no longer drawn: only events matter on this page.
        expect(container.querySelector('[data-span]')).toBeNull();
        expect(container.querySelector('[data-gap]')).toBeNull();

        const marker = container.querySelector('[data-marker="event-1"]') as HTMLAnchorElement;

        expect(marker.tagName).toBe('A');
        expect(marker.getAttribute('href')).toContain('/events/event-1');
        expect(marker.getAttribute('title')).toContain('person');
        expect(marker.getAttribute('title')).toContain('45 s');
        expect(marker.querySelector('svg')).not.toBeNull();
    });

    it('opens the event in a sheet instead of leaving the day', () => {
        vi.stubGlobal('fetch', () => new Promise(() => undefined));

        const { container } = mount({
            coverage: {
                range: DAY,
                spans: [{ start_time: DAY.start, end_time: DAY.start + 3_600, streams: ['main'] }],
                unavailable: [],
            },
            markers: [{ id: 'event-1', start_time: DAY.start + 60, end_time: DAY.start + 105, label: 'person' }],
        });

        const marker = container.querySelector('[data-marker="event-1"]') as HTMLAnchorElement;

        // `fireEvent` returns false when a handler called preventDefault: no navigation happened.
        expect(fireEvent.click(marker)).toBe(false);
        expect(container.querySelector('dialog')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Close dialog', hidden: true })).toBeTruthy();

        vi.unstubAllGlobals();
    });

    it('names the day and camera controls and keeps both day steppers reachable', () => {
        mount();

        expect(screen.getByRole('group', { name: 'Day' })).toBeTruthy();
        expect(screen.getByRole('group', { name: 'Cameras' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Previous day with recordings' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Next day with recordings' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Curte' }).getAttribute('aria-pressed')).toBe(
            'true',
        );
    });

    it('leaves out hours that only have recordings', () => {
        const { container } = mount({
            coverage: {
                range: DAY,
                spans: [
                    { start_time: DAY.start, end_time: DAY.start + 3_600, streams: ['main'] },
                    { start_time: DAY.start + 4 * 3_600, end_time: DAY.start + 5 * 3_600, streams: ['main'] },
                ],
                unavailable: [],
            },
            markers: [
                { id: 'event-4', start_time: DAY.start + 4 * 3_600 + 30, end_time: DAY.start + 4 * 3_600 + 40, label: 'car' },
            ],
        });

        expect(container.querySelectorAll('[data-hour-row]')).toHaveLength(1);
        expect(screen.queryByText(/^No recording /)).toBeNull();
    });

    it('says so when a recorded day has no events', () => {
        mount({
            coverage: {
                range: DAY,
                spans: [{ start_time: DAY.start, end_time: DAY.start + 3_600, streams: ['main'] }],
                unavailable: [],
            },
        });

        expect(screen.getByText('No events this day, only recordings.')).toBeTruthy();
    });
});
