import { Link } from 'inertia-adapter-solid';

import Badge from '../components/ui/Badge';
import AppLayout from '../layouts/AppLayout';

export default function About() {
    return (
        <AppLayout>
            <section class="max-w-3xl space-y-6">
                <div>
                    <Badge tone="warning">SPIKE — temporary</Badge>
                    <h1 class="mt-3 text-2xl font-semibold tracking-tight text-fg">
                        What this scaffold proves
                    </h1>
                </div>

                <ul class="space-y-2 text-sm leading-6 text-fg-muted">
                    <li>Laravel for Rust 0.1.6 serves Inertia pages and returns 200 for the event list.</li>
                    <li>SolidJS renders the pages through <code class="text-fg">inertia-adapter-solid</code>.</li>
                    <li>
                        <code class="text-fg">&lt;Link&gt;</code>, <code class="text-fg">usePage</code> and
                        browser back/forward work without a full reload.
                    </li>
                    <li>A minimal <code class="text-fg">reqwest</code> client reads real events from Frigate 0.18.3.</li>
                    <li>
                        hls.js plays <code class="text-fg">/vod/event/&#123;id&#125;/master.m3u8</code>, never{' '}
                        <code class="text-fg">/api/vod/</code>.
                    </li>
                </ul>

                <p class="text-sm leading-6 text-fg-muted">
                    This page and the event page are placeholders for PBI 001. They will be replaced by the
                    typed client (005), the review player (011) and event navigation (015).
                </p>

                <Link
                    href="/events"
                    class="inline-flex h-9 items-center rounded-control bg-accent px-4 text-sm font-medium text-accent-fg transition-colors hover:bg-accent-strong"
                >
                    Back to events
                </Link>
            </section>
        </AppLayout>
    );
}
