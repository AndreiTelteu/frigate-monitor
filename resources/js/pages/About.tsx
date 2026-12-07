import { Link } from 'inertia-adapter-solid';

import AppLayout from '../layouts/AppLayout';

export default function About() {
    return (
        <AppLayout>
            <section class="max-w-3xl space-y-6">
                <div>
                    <span class="rounded-full border border-amber-400/40 bg-amber-400/10 px-3 py-1 text-xs font-semibold tracking-wide text-amber-200 uppercase">
                        SPIKE — temporary
                    </span>
                    <h1 class="mt-3 text-2xl font-semibold text-white">What this scaffold proves</h1>
                </div>

                <ul class="space-y-2 text-sm leading-6 text-slate-300">
                    <li>Laravel for Rust 0.1.6 serves Inertia pages and returns 200 for the event list.</li>
                    <li>SolidJS renders the pages through <code>inertia-adapter-solid</code>.</li>
                    <li>
                        <code>&lt;Link&gt;</code>, <code>usePage</code> and browser back/forward work without a
                        full reload.
                    </li>
                    <li>A minimal <code>reqwest</code> client reads real events from Frigate 0.18.3.</li>
                    <li>
                        hls.js plays <code>/vod/event/&#123;id&#125;/master.m3u8</code>, never{' '}
                        <code>/api/vod/</code>.
                    </li>
                </ul>

                <p class="text-sm leading-6 text-slate-400">
                    This page and the event page are placeholders for PBI 001. They will be replaced by the
                    typed client (005), the review player (011) and event navigation (015).
                </p>

                <Link
                    href="/events"
                    class="inline-flex rounded-md bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-400"
                >
                    Back to events
                </Link>
            </section>
        </AppLayout>
    );
}
