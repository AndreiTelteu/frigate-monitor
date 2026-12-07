import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';
import { labelDisplayName, labelStyle } from '../../lib/labels';

import Badge from './Badge';

export type LabelBadgeProps = JSX.HTMLAttributes<HTMLSpanElement> & {
    /** Raw Frigate label, e.g. `person` or `license_plate`. */
    label: string;
    /** Overrides the humanised label text. */
    name?: string;
};

/**
 * A badge whose colours come from lib/labels.ts, so timeline markers, grid cards and
 * this badge always agree.
 */
export default function LabelBadge(props: LabelBadgeProps) {
    const [local, rest] = splitProps(props, ['label', 'name', 'class', 'children', 'style']);

    const style = (): JSX.CSSProperties =>
        typeof local.style === 'object' && local.style !== null
            ? { ...labelStyle(local.label), ...local.style }
            : labelStyle(local.label);

    return (
        <Badge {...rest} style={style()} class={cx('uppercase tracking-wide', local.class)}>
            {local.children ?? local.name ?? labelDisplayName(local.label)}
        </Badge>
    );
}
