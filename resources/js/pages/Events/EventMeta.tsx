import { For, Show, type JSX } from 'solid-js';

import Badge from '../../components/ui/Badge';
import LabelBadge from '../../components/ui/LabelBadge';
import { formatMoment, formatNumber, t } from '../../i18n';

import { durationLabel, type EventDetail } from './detail';

function formatMomentOrOpen(epoch: number | null): string {
    return epoch === null ? t('time.inProgress') : formatMoment(epoch);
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
            <Row label={t('meta.camera')}>
                <span class="font-mono">{props.event.camera}</span>
            </Row>

            <Row label={t('meta.label')}>
                <LabelBadge label={props.event.label} />
            </Row>

            <Show when={props.event.sub_label}>
                {(subLabel) => (
                    <Row label={t('meta.subLabel')}>
                        <span>{subLabel()}</span>
                    </Row>
                )}
            </Show>

            <Row label={t('meta.zones')}>
                <Show
                    when={props.event.zones.length > 0}
                    fallback={<span class="text-fg-subtle">{t('common.none')}</span>}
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

            <Row label={t('meta.score')}>
                <span class="font-mono">
                    {props.event.top_score === null ? (
                        <span class="text-fg-subtle">{t('common.unknown')}</span>
                    ) : (
                        formatNumber(props.event.top_score, { minimum: 2, maximum: 2 })
                    )}
                </span>
            </Row>

            <Row label={t('meta.start')}>
                <span>{formatMomentOrOpen(props.event.start_time)}</span>
            </Row>

            <Row label={t('meta.end')}>
                <span>{formatMomentOrOpen(props.event.end_time)}</span>
            </Row>

            <Row label={t('meta.duration')}>
                <span>{durationLabel(props.event.start_time, props.event.end_time)}</span>
            </Row>

            <Row label={t('meta.plate')}>
                <Show
                    when={plate(props.event)}
                    fallback={<span class="text-fg-subtle">{t('meta.notRead')}</span>}
                >
                    {(value) => <span class="font-mono">{value()}</span>}
                </Show>
            </Row>

            <Row label={t('meta.recorded')}>
                <span class="flex flex-wrap gap-1">
                    <Badge tone={props.event.has_clip ? 'success' : 'neutral'}>
                        {props.event.has_clip ? t('meta.clip') : t('meta.noClip')}
                    </Badge>
                    <Badge tone={props.event.has_snapshot ? 'success' : 'neutral'}>
                        {props.event.has_snapshot ? t('meta.snapshot') : t('meta.noSnapshot')}
                    </Badge>
                </span>
            </Row>

            <Show when={props.event.false_positive}>
                <Row label={t('meta.review')}>
                    <Badge tone="danger">{t('meta.falsePositive')}</Badge>
                </Row>
            </Show>

            <Row label={t('meta.eventId')}>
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
