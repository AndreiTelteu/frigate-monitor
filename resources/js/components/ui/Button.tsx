import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

const BASE =
    'inline-flex items-center justify-center gap-2 rounded-control font-medium whitespace-nowrap ' +
    'transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 ' +
    'focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
    'disabled:pointer-events-none disabled:opacity-50';

const VARIANTS: Record<ButtonVariant, string> = {
    primary: 'bg-accent text-accent-fg hover:bg-accent-strong',
    secondary: 'border border-line-strong bg-surface-raised text-fg hover:bg-surface-overlay',
    ghost: 'text-fg-muted hover:bg-white/5 hover:text-fg',
    danger: 'bg-danger text-danger-fg hover:brightness-110',
};

const SIZES: Record<ButtonSize, string> = {
    sm: 'h-8 px-2.5 text-xs',
    md: 'h-9 px-3.5 text-sm',
};

export type ButtonProps = JSX.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: ButtonVariant;
    size?: ButtonSize;
};

export default function Button(props: ButtonProps) {
    const [local, rest] = splitProps(props, ['variant', 'size', 'class', 'children']);

    return (
        <button
            {...rest}
            type={rest.type ?? 'button'}
            class={cx(BASE, VARIANTS[local.variant ?? 'primary'], SIZES[local.size ?? 'md'], local.class)}
        >
            {local.children}
        </button>
    );
}
