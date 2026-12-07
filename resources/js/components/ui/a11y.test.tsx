/**
 * The dialog / toast / error primitives, held to PBI 029's rules: a dialog is labelled by its own
 * title, a message is announced politely rather than as an interrupting alert, and every control in
 * the primitives has a name.
 *
 * jsdom does not implement the modal top layer, so the dialog tests never call `showModal`: they
 * assert the ARIA wiring, the Escape/cancel path and the close handlers, which is what the
 * component owns.
 */

import { fireEvent, render, screen } from '@solidjs/testing-library';
import { describe, expect, it, vi } from 'vitest';

import Dialog from './Dialog';
import ErrorState from './ErrorState';
import Toast from './Toast';

describe('Dialog', () => {
    it('is labelled by its title and described by its description', () => {
        render(() => (
            <Dialog
                open={false}
                title="Delete this tag?"
                description="The tag is removed from every event."
                onClose={() => undefined}
            >
                <p>Body</p>
            </Dialog>
        ));

        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        const titleId = dialog.getAttribute('aria-labelledby');
        const descriptionId = dialog.getAttribute('aria-describedby');

        expect(titleId).toBeTruthy();
        expect(document.getElementById(titleId!)?.textContent).toBe('Delete this tag?');
        expect(document.getElementById(descriptionId!)?.textContent).toBe(
            'The tag is removed from every event.',
        );
    });

    it('keeps a close control and routes cancel (Escape) back to the caller', () => {
        const onClose = vi.fn();

        render(() => (
            <Dialog open={false} title="Rename" onClose={onClose}>
                <p>Body</p>
            </Dialog>
        ));

        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        const close = dialog.querySelector('button[aria-label="Close dialog"]');

        expect(close).toBeTruthy();

        fireEvent(dialog, new Event('cancel'));

        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.click(close as HTMLButtonElement);

        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('offers a footer close that is not the header icon', () => {
        const onClose = vi.fn();

        render(() => (
            <Dialog open={false} title="Rename" onClose={onClose}>
                <p>Body</p>
            </Dialog>
        ));

        const dialog = document.querySelector('dialog') as HTMLDialogElement;
        const footer = Array.from(dialog.querySelectorAll('button')).find(
            (button) => button.textContent === 'Close',
        );

        expect(footer).toBeTruthy();

        fireEvent.click(footer as HTMLButtonElement);

        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe('Toast', () => {
    it('announces politely, including a failure', () => {
        render(() => <Toast tone="danger">Could not save the note.</Toast>);

        const toast = screen.getByRole('status');

        expect(toast.getAttribute('aria-live')).toBe('polite');
        expect(toast.getAttribute('aria-atomic')).toBe('true');
        expect(toast.textContent).toContain('Could not save the note.');
        expect(document.querySelector('[role="alert"]')).toBeNull();
    });

    it('names its dismiss control', () => {
        const onDismiss = vi.fn();

        render(() => (
            <Toast onDismiss={onDismiss}>Saved.</Toast>
        ));

        fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));

        expect(onDismiss).toHaveBeenCalledTimes(1);
    });
});

describe('ErrorState', () => {
    it('reports the failure as a polite status with a named retry', () => {
        const onRetry = vi.fn();

        render(() => (
            <ErrorState
                title="Could not load the next page"
                message="The server returned 502."
                onRetry={onRetry}
                retryLabel="Try that page again"
            />
        ));

        const status = screen.getByRole('status');

        expect(status.getAttribute('aria-live')).toBe('polite');
        expect(status.textContent).toContain('Could not load the next page');
        expect(status.textContent).toContain('The server returned 502.');

        fireEvent.click(screen.getByRole('button', { name: 'Try that page again' }));

        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('lets a caller opt back into an interrupting alert', () => {
        render(() => <ErrorState role="alert" title="Session expired" />);

        const alert = screen.getByRole('alert');

        expect(alert.textContent).toContain('Session expired');
        expect(alert.getAttribute('aria-live')).toBe('assertive');
    });
});
