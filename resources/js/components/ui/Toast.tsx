import { Show, splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';
import { t } from '../../i18n';

export type ToastTone = 'info' | 'success' | 'danger';

const TONES: Record<ToastTone, string> = {
    info: 'border-info/40',
    success: 'border-success/40',
    danger: 'border-danger/40',
};

const DOTS: Record<ToastTone, string> = {
    info: 'bg-info',
    success: 'bg-success',
    danger: 'bg-danger',
};

export type ToastProps = JSX.HTMLAttributes<HTMLDivElement> & {
    tone?: ToastTone;
    onDismiss?: () => void;
};

/**
 * One toast item. The page owns the list and the timers; this component only paints
 * and announces, so there is no hidden global toast store.
 *
 * Everything is announced politely, including a failure: PBI 029 asks for `status` rather than an
 * interrupting `alert`, because a toast never blocks the work the reviewer is doing. A caller that
 * must interrupt can still pass `role="alert"` and `aria-live="assertive"`.
 */
export default function Toast(props: ToastProps) {
    const [local, rest] = splitProps(props, ['tone', 'onDismiss', 'class', 'children']);
    const tone = () => local.tone ?? 'info';
    const role = () => rest.role ?? 'status';

    return (
        <div
            {...rest}
            role={role()}
            aria-live={rest['aria-live'] ?? (role() === 'alert' ? 'assertive' : 'polite')}
            aria-atomic="true"
            class={cx(
                'pointer-events-auto flex w-full items-start gap-3 rounded-panel border bg-surface-overlay/95',
                'p-3 shadow-popover backdrop-blur',
                TONES[tone()],
                local.class,
            )}
        >
            <span aria-hidden="true" class={cx('mt-1.5 size-2 shrink-0 rounded-pill', DOTS[tone()])} />
            <div class="min-w-0 flex-1 text-sm text-fg">{local.children}</div>
            <Show when={local.onDismiss}>
                <button
                    type="button"
                    aria-label={t('common.dismiss')}
                    class="-mt-1 -mr-1 grid size-7 shrink-0 place-items-center rounded-control text-fg-subtle transition-colors hover:bg-white/5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => local.onDismiss?.()}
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
            </Show>
        </div>
    );
}
