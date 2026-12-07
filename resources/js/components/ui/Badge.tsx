import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';

const BASE =
    'inline-flex items-center gap-1.5 rounded-pill border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap';

const TONES: Record<BadgeTone, string> = {
    neutral: 'border-line-strong bg-white/5 text-fg-muted',
    accent: 'border-accent/40 bg-accent/15 text-accent-strong',
    success: 'border-success/40 bg-success/15 text-success',
    warning: 'border-warning/40 bg-warning/15 text-warning',
    danger: 'border-danger/40 bg-danger/15 text-danger',
    info: 'border-info/40 bg-info/15 text-info',
};

export type BadgeProps = JSX.HTMLAttributes<HTMLSpanElement> & {
    tone?: BadgeTone;
};

export default function Badge(props: BadgeProps) {
    const [local, rest] = splitProps(props, ['tone', 'class', 'children']);

    return (
        <span {...rest} class={cx(BASE, TONES[local.tone ?? 'neutral'], local.class)}>
            {local.children}
        </span>
    );
}
