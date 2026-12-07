import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';

export type SkeletonProps = JSX.HTMLAttributes<HTMLDivElement> & {
    /** Use `circle` for avatars, `text` for a line of copy. */
    shape?: 'block' | 'text' | 'circle';
};

const SHAPES: Record<NonNullable<SkeletonProps['shape']>, string> = {
    block: 'h-24 w-full rounded-panel',
    text: 'h-3 w-full rounded-control',
    circle: 'size-9 rounded-pill',
};

export default function Skeleton(props: SkeletonProps) {
    const [local, rest] = splitProps(props, ['shape', 'class']);

    return (
        <div
            {...rest}
            aria-hidden={rest['aria-hidden'] ?? 'true'}
            class={cx('animate-pulse bg-tint-strong', SHAPES[local.shape ?? 'block'], local.class)}
        />
    );
}
