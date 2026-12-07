import { Link, usePage } from 'inertia-adapter-solid';
import type { JSX } from 'solid-js';

type SharedProps = {
    name?: string;
};

export default function AppLayout(props: { children: JSX.Element }) {
    const page = usePage<SharedProps>();

    return (
        <div class="min-h-screen bg-slate-950 text-slate-100">
            <header class="border-b border-white/10 bg-slate-900/60 backdrop-blur">
                <div class="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-6 py-4">
                    <Link href="/events" class="text-lg font-semibold tracking-tight text-white">
                        Frigate Monitor
                    </Link>
                    <nav class="flex items-center gap-1 text-sm">
                        <Link
                            href="/events"
                            class={`rounded-md px-3 py-1.5 transition ${
                                page.url.startsWith('/events')
                                    ? 'bg-sky-500/20 text-sky-200'
                                    : 'text-slate-300 hover:bg-white/5'
                            }`}
                        >
                            Events
                        </Link>
                        <Link
                            href="/about"
                            class={`rounded-md px-3 py-1.5 transition ${
                                page.url.startsWith('/about')
                                    ? 'bg-sky-500/20 text-sky-200'
                                    : 'text-slate-300 hover:bg-white/5'
                            }`}
                        >
                            About spike
                        </Link>
                    </nav>
                    <span class="ml-auto text-xs text-slate-400">{page.props.name}</span>
                </div>
            </header>

            <main class="mx-auto max-w-6xl px-6 py-8">{props.children}</main>

            <footer class="mx-auto flex max-w-6xl flex-wrap items-center gap-3 border-t border-white/10 px-6 py-4 text-xs text-slate-400">
                <span>Current URL: {page.url}</span>
                {/* SPIKE: proves Inertia history integration for PBI 001. */}
                <button
                    type="button"
                    class="rounded border border-white/15 px-2 py-1 hover:bg-white/5"
                    onClick={() => window.history.back()}
                >
                    ← Back
                </button>
                <button
                    type="button"
                    class="rounded border border-white/15 px-2 py-1 hover:bg-white/5"
                    onClick={() => window.history.forward()}
                >
                    Forward →
                </button>
            </footer>
        </div>
    );
}
