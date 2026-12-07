import { For, Show, type JSX } from 'solid-js';

import Badge from '../../components/ui/Badge';
import LabelBadge from '../../components/ui/LabelBadge';

import { durationLabel, type EventDetail } from './detail';

const moment = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

function formatMoment(epoch: number | null): string {
    return epoch === null ? 'in progress' : moment.format(new Date(epoch * 1000));
}

/** The detection's plate, when the local row carries one. */
function plate(event: EventDetail): string | null {
    const value = event.data?.['recognized_license_plate'];

    return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Everything the local event row knows, read from the server-rendered props so a deep link paints
 * the same panel with or without a working NVR.
 */
export default function EventMeta(props: { event: EventDetail }) {
    return (
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-xs">
            <Row label="Camera">
                <span class="font-mono">{props.event.camera}</span>
            </Row>

            <Row label="Label">
                <LabelBadge label={props.event.label} />
            </Row>

            <Show when={props.event.sub_label}>
                {(subLabel) => (
                    <Row label="Sub-label">
                        <span>{subLabel()}</span>
                    </Row>
                )}
            </Show>

            <Row label="Zones">
                <Show
                    when={props.event.zones.length > 0}
                    fallback={<span class="text-fg-subtle">none</span>}
                >
                    <span class="flex flex-wrap gap-1">
                        <For each={props.event.zones}>
                            {(zone) => (
                                <Badge tone="neutral" class="font-mono">
                                    {zone}
                                </Badge>
                            )}
                        </For>
                    </span>
                </Show>
            </Row>

            <Row label="Score">
                <span class="font-mono">
                    {props.event.top_score === null ? (
                        <span class="text-fg-subtle">unknown</span>
                    ) : (
                        props.event.top_score.toFixed(2)
                    )}
                </span>
            </Row>

            <Row label="Start">
                <span>{formatMoment(props.event.start_time)}</span>
            </Row>

            <Row label="End">
                <span>{formatMoment(props.event.end_time)}</span>
            </Row>

            <Row label="Duration">
                <span>{durationLabel(props.event.start_time, props.event.end_time)}</span>
            </Row>

            <Row label="Plate">
                <Show when={plate(props.event)} fallback={<span class="text-fg-subtle">not read</span>}>
                    {(value) => <span class="font-mono">{value()}</span>}
                </Show>
            </Row>

            <Row label="Recorded">
                <span class="flex flex-wrap gap-1">
                    <Badge tone={props.event.has_clip ? 'success' : 'neutral'}>
                        {props.event.has_clip ? 'clip' : 'no clip'}
                    </Badge>
                    <Badge tone={props.event.has_snapshot ? 'success' : 'neutral'}>
                        {props.event.has_snapshot ? 'snapshot' : 'no snapshot'}
                    </Badge>
                </span>
            </Row>

            <Show when={props.event.false_positive}>
                <Row label="Review">
                    <Badge tone="danger">marked false positive</Badge>
                </Row>
            </Show>

            <Row label="Event id">
                <span class="font-mono break-all text-fg-subtle">{props.event.id}</span>
            </Row>
        </dl>
    );
}

function Row(props: { label: string; children: JSX.Element }) {
    return (
        <>
            <dt class="text-fg-subtle">{props.label}</dt>
            <dd class="min-w-0 text-fg">{props.children}</dd>
        </>
    );
}
