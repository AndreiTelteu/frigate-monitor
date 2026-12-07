import { render, screen } from '@solidjs/testing-library';
import { describe, expect, it } from 'vitest';

import EmptyState from './EmptyState';

describe('EmptyState', () => {
    it('announces the title and description as a status region', () => {
        render(() => (
            <EmptyState
                title="No events in this range"
                description="Widen the time range or clear the label filter."
                action={<a href="/events">Reset filters</a>}
            />
        ));

        const status = screen.getByRole('status');

        expect(status.textContent).toContain('No events in this range');
        expect(status.textContent).toContain('Widen the time range or clear the label filter.');
        expect(screen.getByRole('link', { name: 'Reset filters' }).getAttribute('href')).toBe('/events');
    });

    it('keeps the caller class and forwards ARIA props', () => {
        render(() => <EmptyState title="Nothing here" class="mt-4" aria-label="Empty event list" />);

        const status = screen.getByRole('status', { name: 'Empty event list' });

        expect(status.className).toContain('mt-4');
        expect(status.className).toContain('border-dashed');
    });
});
