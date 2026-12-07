import { splitProps, type JSX } from 'solid-js';

import { cx } from '../../lib/classes';
import { labelName, labelStyle } from '../../lib/labels';

import Badge from './Badge';

export type LabelBadgeProps = JSX.HTMLAttributes<HTMLSpanElement> & {
    /** Raw Frigate label, e.g. `person` or `license_plate`. */
    label: string;
    /** Overrides the translated label text. */
    name?: string;
};

/**
 * A badge whose colours come from lib/labels.ts, so timeline markers, grid cards and
 * this badge always agree. The text is the viewer's word for it ("Persoană"), not Frigate's.
 */
export default function LabelBadge(props: LabelBadgeProps) {
    const [local, rest] = splitProps(props, ['label', 'name', 'class', 'children', 'style']);

    const style = (): JSX.CSSProperties =>
        typeof local.style === 'object' && local.style !== null
            ? { ...labelStyle(local.label), ...local.style }
            : labelStyle(local.label);

    return (
        <Badge {...rest} style={style()} class={cx(local.class)}>
            {local.children ?? local.name ?? labelName(local.label)}
        </Badge>
    );
}
