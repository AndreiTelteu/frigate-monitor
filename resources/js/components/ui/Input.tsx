import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

const BASE =
    'block w-full rounded-control border border-line bg-surface-raised px-3 py-2 text-sm text-fg ' +
    'placeholder:text-fg-subtle transition-colors duration-150 ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
    'focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
    'disabled:cursor-not-allowed disabled:opacity-50 ' +
    'aria-invalid:border-danger';

export type InputProps = JSX.InputHTMLAttributes<HTMLInputElement> & {
    /** Marks the field invalid for styling and assistive tech. */
    invalid?: boolean;
};

export default function Input(props: InputProps) {
    const [local, rest] = splitProps(props, ['invalid', 'class']);

    return (
        <input
            {...rest}
            aria-invalid={local.invalid ? 'true' : rest['aria-invalid']}
            class={cx(BASE, local.class)}
        />
    );
}
