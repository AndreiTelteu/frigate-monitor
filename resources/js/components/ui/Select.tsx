import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

const BASE =
    'block w-full appearance-none rounded-control border border-line bg-surface-raised py-2 pr-9 pl-3 ' +
    'text-sm text-fg transition-colors duration-150 ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
    'focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
    'disabled:cursor-not-allowed disabled:opacity-50';

export type SelectProps = JSX.SelectHTMLAttributes<HTMLSelectElement> & {
    invalid?: boolean;
};

export default function Select(props: SelectProps) {
    const [local, rest] = splitProps(props, ['invalid', 'class', 'children']);

    return (
        <div class="relative w-full">
            <select
                {...rest}
                aria-invalid={local.invalid ? 'true' : rest['aria-invalid']}
                class={cx(BASE, local.class)}
            >
                {local.children}
            </select>
            <svg
                aria-hidden="true"
                viewBox="0 0 20 20"
                fill="none"
                class="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-fg-subtle"
            >
                <path
                    d="M6 8l4 4 4-4"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                />
            </svg>
        </div>
    );
}
