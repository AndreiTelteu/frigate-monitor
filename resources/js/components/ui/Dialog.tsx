import { Show, createEffect, createUniqueId, splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';
import { t } from '../../i18n';

import Button from './Button';

export type DialogProps = Omit<
    JSX.DialogHtmlAttributes<HTMLDialogElement>,
    'open' | 'onClose' | 'title' | 'children'
> & {
    open: boolean;
    title: string;
    description?: string;
    onClose: () => void;
    children?: JSX.Element;
    footer?: JSX.Element;
};

/**
 * Controlled native <dialog>. The caller owns the `open` signal, so no modal state
 * leaks into a global store; Escape, backdrop click and the close button all route
 * back through onClose.
 *
 * `showModal` gives the modal its own focus trap, `aria-modal` and focus restoration to the
 * invoker — PBI 029's rule is that dialogs are the only place that traps focus, so nothing here
 * adds a second mechanism. The `close` listener keeps the controlled signal honest if the element
 * is dismissed by the platform rather than by one of the handlers above.
 */
export default function Dialog(props: DialogProps) {
    const [local, rest] = splitProps(props, [
        'open',
        'title',
        'description',
        'onClose',
        'children',
        'footer',
        'class',
    ]);

    let dialog!: HTMLDialogElement;
    const titleId = createUniqueId();
    const descriptionId = createUniqueId();

    createEffect(() => {
        if (!dialog) {
            return;
        }

        if (local.open && !dialog.open) {
            dialog.showModal?.();
        } else if (!local.open && dialog.open) {
            dialog.close();
        }
    });

    return (
        <dialog
            {...rest}
            ref={dialog}
            aria-labelledby={rest['aria-labelledby'] ?? titleId}
            aria-describedby={
                local.description ? (rest['aria-describedby'] ?? descriptionId) : rest['aria-describedby']
            }
            onCancel={(event) => {
                event.preventDefault();
                local.onClose();
            }}
            onClose={() => {
                // Fires after our own `dialog.close()` too; only a platform dismissal (or a child
                // that closes the element directly) finds the caller still expecting it open.
                if (local.open) {
                    local.onClose();
                }
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) {
                    local.onClose();
                }
            }}
            class={cx(
                'w-[min(32rem,calc(100vw-2rem))] rounded-panel border border-line-strong bg-surface p-0',
                'text-fg shadow-popover backdrop:bg-black/70 backdrop:backdrop-blur-sm',
                local.class,
            )}
        >
            <div class="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
                <div class="space-y-1">
                    <h2 id={titleId} class="text-sm font-semibold text-fg">
                        {local.title}
                    </h2>
                    <Show when={local.description}>
                        <p id={descriptionId} class="text-xs text-fg-muted">
                            {local.description}
                        </p>
                    </Show>
                </div>
                <button
                    type="button"
                    aria-label={t('common.closeDialog')}
                    class="-mt-1 -mr-1 grid size-7 shrink-0 place-items-center rounded-control text-fg-subtle transition-colors hover:bg-white/5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => local.onClose()}
                >
                    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" class="size-4">
                        <path
                            d="M6 6l8 8M14 6l-8 8"
                            stroke="currentColor"
                            stroke-width="1.5"
                            stroke-linecap="round"
                        />
                    </svg>
                </button>
            </div>

            <div class="px-5 py-4 text-sm text-fg-muted">{local.children}</div>

            <Show when={local.footer}>
                <div class="flex justify-end gap-2 border-t border-line px-5 py-3">{local.footer}</div>
            </Show>

            <Show when={!local.footer}>
                <div class="flex justify-end border-t border-line px-5 py-3">
                    <Button variant="secondary" size="sm" onClick={() => local.onClose()}>
                        {t('common.close')}
                    </Button>
                </div>
            </Show>
        </dialog>
    );
}
