/**
 * The metadata panel is a pure function of the local event row, so the acceptance criterion
 * "renders the event's metadata" is asserted here instead of through a browser: no network, no
 * player, no time zone assumptions beyond the row itself.
 *
 * Kept as `.ts` (not `.tsx`): the Inertia Vite plugin treats every `pages/**\/*.tsx` as a page
 * entry, so a JSX test file under `pages/` would be shipped as a chunk.
 */

import { render, screen } from '@solidjs/testing-library';
import { createComponent } from 'solid-js';
import { describe, expect, it } from 'vitest';

import EventMeta from './EventMeta';
import type { EventDetail } from './detail';

const EVENT: EventDetail = {
    id: '1796379544.703305-lsyqwz',
    camera: 'curte',
    label: 'person',
    sub_label: 'alice',
    zones: ['driveway', 'garden'],
    start_time: 1_796_379_544.7,
    end_time: 1_796_379_558.9,
    top_score: 0.8234,
    false_positive: true,
    has_clip: true,
    has_snapshot: false,
    plus_id: null,
    box: null,
    data: { recognized_license_plate: 'B123XYZ' },
};

function panel(event: EventDetail) {
    return render(() => createComponent(EventMeta, { event }));
}

/** A label can legitimately appear twice (badge plus text), so presence is what matters. */
function expectText(text: string): void {
    expect(screen.getAllByText(text).length).toBeGreaterThan(0);
}

describe('EventMeta', () => {
    it('shows every field of the local row', () => {
        const { container } = panel(EVENT);

        expectText('curte');
        // The label is shown in the viewer's language, not as Frigate's raw `person`.
        expectText('Person');
        expectText('alice');
        expectText('driveway');
        expectText('garden');
        expectText('0.82');
        expectText('14.2 s');
        expectText('B123XYZ');
        expectText('clip');
        expectText('no snapshot');
        expectText('marked false positive');
        expectText(EVENT.id);

        expect(container.textContent).not.toContain('undefined');
        expect(container.textContent).not.toContain('NaN');
    });

    it('degrades instead of inventing values it does not have', () => {
        panel({
            ...EVENT,
            sub_label: null,
            zones: [],
            top_score: null,
            end_time: null,
            false_positive: false,
            has_clip: false,
            has_snapshot: true,
            data: {},
        });

        expect(screen.queryByText('Sub-label')).toBeNull();
        expectText('none');
        expectText('unknown');
        expectText('in progress');
        expectText('not read');
        expectText('no clip');
        expect(screen.queryByText('marked false positive')).toBeNull();
    });
});
