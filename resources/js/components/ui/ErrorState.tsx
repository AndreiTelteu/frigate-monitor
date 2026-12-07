import { Show, splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

import Button from './Button';

export type ErrorStateProps = JSX.HTMLAttributes<HTMLDivElement> & {
    title?: string;
    message?: string;
    /** Adds a retry action; omit it for a terminal error. */
    onRetry?: () => void;
    retryLabel?: string;
    details?: string;
};

export default function ErrorState(props: ErrorStateProps) {
    const [local, rest] = splitProps(props, [
        'title',
        'message',
        'onRetry',
        'retryLabel',
        'details',
        'class',
        'children',
    ]);

    return (
        <div
            {...rest}
            role={rest.role ?? 'alert'}
            class={cx('rounded-panel border border-danger/40 bg-danger/8 p-5', local.class)}
        >
            <h2 class="text-sm font-semibold text-danger">{local.title ?? 'Something went wrong'}</h2>
            <Show when={local.message}>
                <p class="mt-1 text-sm text-fg-muted">{local.message}</p>
            </Show>
            {local.children}
            <Show when={local.details}>
                <pre class="mt-3 overflow-x-auto rounded-control bg-black/40 p-3 text-xs text-fg-subtle">
                    {local.details}
                </pre>
            </Show>
            <Show when={local.onRetry}>
                <div class="mt-4">
                    <Button variant="secondary" size="sm" onClick={() => local.onRetry?.()}>
                        {local.retryLabel ?? 'Try again'}
                    </Button>
                </div>
            </Show>
        </div>
    );
}
