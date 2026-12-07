import { Link, usePage } from 'inertia-adapter-solid';
import { For, type JSX } from 'solid-js';

import { cx } from '../lib/classes';
import Button from '../components/ui/Button';

type SharedProps = {
    name?: string;
};

const NAV: Array<{ href: string; label: string }> = [
    { href: '/events', label: 'Events' },
    { href: '/timeline', label: 'Timeline' },
    { href: '/live', label: 'Live' },
    { href: '/settings', label: 'Settings' },
];

export default function AppLayout(props: { children: JSX.Element }) {
    const page = usePage<SharedProps>();

    const path = () => page.url.split('?')[0];
    const isActive = (href: string) => {
        const current = path();

        // `/` renders the events index, so Events stays active there too.
        return current === href || current.startsWith(`${href}/`) || (href === '/events' && current === '/');
    };

    return (
        <div class="flex min-h-screen flex-col bg-canvas text-fg">
            <a
                href="#main"
                class="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-accent focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-accent-fg"
            >
                Skip to content
            </a>

            <header class="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur">
                <div class="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
                    <Link href="/events" class="group flex items-center gap-2" aria-label="Frigate Monitor home">
                        <span class="grid size-6 place-items-center rounded-control bg-accent text-2xs font-bold text-accent-fg">
                            FM
                        </span>
                        <span class="text-sm font-semibold tracking-tight text-fg">Frigate Monitor</span>
                    </Link>

                    <nav
                        aria-label="Primary"
                        class="order-3 -mx-1 flex w-full items-center gap-1 overflow-x-auto px-1 text-sm sm:order-none sm:ml-2 sm:w-auto"
                    >
                        <For each={NAV}>
                            {(item) => (
                                <Link
                                    href={item.href}
                                    aria-current={isActive(item.href) ? 'page' : undefined}
                                    class={cx(
                                        'rounded-control border px-3 py-1.5 whitespace-nowrap transition-colors',
                                        isActive(item.href)
                                            ? 'border-accent/40 bg-accent/15 font-medium text-accent-strong'
                                            : 'border-transparent text-fg-muted hover:bg-white/5 hover:text-fg',
                                    )}
                                >
                                    {item.label}
                                </Link>
                            )}
                        </For>
                    </nav>

                    <span class="ml-auto truncate text-2xs tracking-[0.18em] text-fg-subtle uppercase">
                        {page.props.name}
                    </span>
                </div>
            </header>

            <main id="main" tabindex="-1" class="mx-auto w-full max-w-[1200px] flex-1 px-4 py-6 sm:px-6">
                {props.children}
            </main>

            <footer class="mt-auto border-t border-line">
                <div class="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-3 px-4 py-3 text-xs text-fg-subtle sm:px-6">
                    <span class="font-mono">{page.url}</span>
                    <Link href="/about" class="rounded-control px-1.5 py-0.5 hover:bg-white/5 hover:text-fg">
                        About the spike
                    </Link>
                    <div class="ml-auto flex items-center gap-1">
                        {/* SPIKE: proves Inertia history integration for PBI 001. */}
                        <Button variant="ghost" size="sm" onClick={() => window.history.back()}>
                            ← Back
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => window.history.forward()}>
                            Forward →
                        </Button>
                    </div>
                </div>
            </footer>
        </div>
    );
}
