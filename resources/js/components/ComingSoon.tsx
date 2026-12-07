import { type JSX } from 'solid-js';

import { t } from '../i18n';
import Badge from './ui/Badge';

/**
 * Placeholder body for routes that are registered so navigation never 404s.
 * Each page is replaced by its own PBI; this component disappears with the last one.
 */
export default function ComingSoon(props: {
    title: string;
    pbi: string;
    description: string;
    children?: JSX.Element;
}) {
    return (
        <section class="max-w-2xl space-y-4">
            <Badge tone="warning">{t('common.comingIn', { pbi: props.pbi })}</Badge>
            <div class="space-y-2">
                <h1 class="text-2xl font-semibold tracking-tight text-fg">{props.title}</h1>
                <p class="text-sm leading-6 text-fg-muted">{props.description}</p>
            </div>
            <div class="rounded-panel border border-line bg-surface/60 p-4 text-sm leading-6 text-fg-muted">
                {t('common.comingSoon', { pbi: props.pbi })}
            </div>
            {props.children}
        </section>
    );
}
