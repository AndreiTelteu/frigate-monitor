import { type JSX } from 'solid-js';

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
            <Badge tone="warning">Coming in {props.pbi}</Badge>
            <div class="space-y-2">
                <h1 class="text-2xl font-semibold tracking-tight text-fg">{props.title}</h1>
                <p class="text-sm leading-6 text-fg-muted">{props.description}</p>
            </div>
            <div class="rounded-panel border border-line bg-surface/60 p-4 text-sm leading-6 text-fg-muted">
                This route exists so the primary navigation is complete. The real page ships with {props.pbi};
                until then it renders this placeholder.
            </div>
            {props.children}
        </section>
    );
}
