import { render, screen } from '@solidjs/testing-library';
import { describe, expect, it, vi } from 'vitest';

import Button from './Button';

describe('Button', () => {
    it('renders its label and keeps the caller class', () => {
        render(() => <Button class="my-extra-class">Save event</Button>);

        const button = screen.getByRole('button', { name: 'Save event' });

        expect(button.className).toContain('my-extra-class');
        expect(button.className).toContain('rounded-control');
    });

    it('defaults to type="button" so it cannot submit a surrounding form by accident', () => {
        render(() => <Button>Plain</Button>);

        expect(screen.getByRole('button').getAttribute('type')).toBe('button');
    });

    it('forwards ARIA props and an explicit type', () => {
        render(() => (
            <Button type="submit" aria-label="Delete event" aria-describedby="delete-hint">
                ×
            </Button>
        ));

        const button = screen.getByRole('button', { name: 'Delete event' });

        expect(button.getAttribute('type')).toBe('submit');
        expect(button.getAttribute('aria-describedby')).toBe('delete-hint');
    });

    it('calls onClick when pressed', () => {
        const onClick = vi.fn();
        render(() => <Button onClick={onClick}>Retry</Button>);

        screen.getByRole('button', { name: 'Retry' }).click();

        expect(onClick).toHaveBeenCalledTimes(1);
    });
});
