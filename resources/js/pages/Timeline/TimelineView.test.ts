import { fireEvent, render, screen } from '@solidjs/testing-library';
import { createComponent } from 'solid-js';
import { describe, expect, it } from 'vitest';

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
    it('renders the empty state instead of a timeline frame for an empty day', () => {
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

    it('draws coverage, hatching and label-coloured markers on a recorded day', () => {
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
        expect(container.querySelector('[data-span]')).not.toBeNull();
        expect(container.querySelector('[data-gap]')).not.toBeNull();

        const marker = container.querySelector('[data-marker="event-1"]') as HTMLElement;

        expect(marker).not.toBeNull();
        expect(marker.getAttribute('title')).toContain('person');
        expect(marker.getAttribute('title')).toContain('45 s');
        expect(marker.style.backgroundColor).toContain('--color-label-person');
    });

    it('groups the day and zoom controls under the label a reader sees', () => {
        mount();

        expect(screen.getByRole('group', { name: 'Day' })).toBeTruthy();
        expect(screen.getByRole('group', { name: 'Zoom' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Previous day with recordings' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Next day with recordings' })).toBeTruthy();
    });

    it('makes every hour a named, pressed-state button instead of a mouse-only track', () => {
        mount({
            coverage: {
                range: DAY,
                spans: [{ start_time: DAY.start, end_time: DAY.end, streams: ['main'] }],
                unavailable: [],
            },
        });

        const hours = screen.getAllByRole('button', { name: /^Show \d{2}:\d{2}/ });

        expect(hours).toHaveLength(24);
        expect(hours[0].getAttribute('aria-pressed')).toBe('false');

        fireEvent.click(hours[3]);

        expect(hours[3].getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByRole('button', { name: 'Day' }).getAttribute('aria-pressed')).toBe(
            'false',
        );
    });

    it('gives a marker a name a screen reader can announce and keeps it focusable', () => {
        const { container } = mount({
            coverage: {
                range: DAY,
                spans: [{ start_time: DAY.start, end_time: DAY.start + 3_600, streams: ['main'] }],
                unavailable: [],
            },
            markers: [
                {
                    id: 'event-2',
                    start_time: DAY.start + 120,
                    end_time: DAY.start + 150,
                    label: 'car',
                },
            ],
        });

        const marker = container.querySelector('[data-marker="event-2"]') as HTMLElement;

        expect(marker.tagName).toBe('BUTTON');
        expect(marker.getAttribute('aria-label')).toContain('car');
        expect(marker.getAttribute('tabindex')).toBeNull();
    });
});
