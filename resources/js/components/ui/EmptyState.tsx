import { Show, splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

export type EmptyStateProps = JSX.HTMLAttributes<HTMLDivElement> & {
    title: string;
    description?: string;
    /** Rendered below the copy, e.g. a reset-filters Button. */
    action?: JSX.Element;
    icon?: JSX.Element;
};

export default function EmptyState(props: EmptyStateProps) {
    const [local, rest] = splitProps(props, ['title', 'description', 'action', 'icon', 'class', 'children']);

    return (
        <div
            {...rest}
            role={rest.role ?? 'status'}
            class={cx(
                'flex flex-col items-center gap-3 rounded-panel border border-dashed border-line-strong',
                'bg-surface/60 px-6 py-10 text-center',
                local.class,
            )}
        >
            <Show when={local.icon}>{local.icon}</Show>
            <div class="space-y-1">
                <h2 class="text-sm font-medium text-fg">{local.title}</h2>
                <Show when={local.description}>
                    <p class="max-w-sm text-sm text-fg-muted">{local.description}</p>
                </Show>
            </div>
            {local.children}
            <Show when={local.action}>{local.action}</Show>
        </div>
    );
}
