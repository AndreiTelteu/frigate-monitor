import { Link, usePage } from 'inertia-adapter-solid';
import { For, Show, onCleanup, onMount, type JSX } from 'solid-js';

import { cx } from '../lib/classes';
import { createHealthMonitor, healthBanners, type BannerTone } from '../lib/health';
import PushPrompt from '../components/PushPrompt';
import Badge from '../components/ui/Badge';
import { t, type MessageKey } from '../i18n';

type SharedProps = {
    name?: string;
};

type NavIcon = 'events' | 'live' | 'timeline' | 'settings';

const NAV: Array<{ href: string; label: MessageKey; icon: NavIcon }> = [
    { href: '/events', label: 'nav.events', icon: 'events' },
    { href: '/live', label: 'nav.live', icon: 'live' },
    { href: '/timeline', label: 'nav.timeline', icon: 'timeline' },
    { href: '/settings', label: 'nav.settings', icon: 'settings' },
];

/** The banner's frame and its badge tone; `info` is a degradation that blocks nothing. */
const BANNER_STYLES: Record<BannerTone, { frame: string; badge: 'danger' | 'warning' | 'info' }> = {
    danger: { frame: 'border-danger/40 bg-danger/8', badge: 'danger' },
    warning: { frame: 'border-warning/40 bg-warning/8', badge: 'warning' },
    info: { frame: 'border-line bg-surface/60', badge: 'info' },
};

/** One drawn icon set: 24px grid, 1.75 stroke, round caps. */
function NavGlyph(props: { name: NavIcon }) {
    return (
        <svg
            viewBox="0 0 24 24"
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            class="shrink-0"
        >
            <Show when={props.name === 'events'}>
                <rect x="3.5" y="5" width="17" height="14" rx="3" />
                <circle cx="9" cy="10.5" r="1.6" />
                <path d="m4.5 17 4.2-3.6a1.6 1.6 0 0 1 2.1 0L14 16.5l2.2-1.8a1.6 1.6 0 0 1 2 0l1.8 1.5" />
            </Show>
            <Show when={props.name === 'live'}>
                <rect x="3" y="6.5" width="12.5" height="11" rx="3" />
                <path d="m15.5 10.5 5-2.5v8l-5-2.5" />
            </Show>
            <Show when={props.name === 'timeline'}>
                <circle cx="12" cy="12" r="8.5" />
                <path d="M12 7.5V12l3 2" />
            </Show>
            <Show when={props.name === 'settings'}>
                <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
                <circle cx="15" cy="7" r="2" />
                <circle cx="9" cy="17" r="2" />
            </Show>
        </svg>
    );
}

export default function AppLayout(props: {
    children: JSX.Element;
    /** Pages that pin their own content to the top (the player) let the header scroll away. */
    stickyHeader?: boolean;
}) {
    const page = usePage<SharedProps>();

    // `/api/health` is cheap and bounded server-side; polling it here means a Frigate outage or a
    // stopped worker is visible on every page, not only where a page happens to render a status.
    const health = createHealthMonitor();
    const banners = () => healthBanners(health.report());

    onMount(() => health.start());
    onCleanup(() => health.stop());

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
                {t('nav.skip')}
            </a>

            <header
                class={cx(
                    'z-30 border-b border-line bg-canvas/95 backdrop-blur',
                    props.stickyHeader === false ? 'relative' : 'sticky top-0',
                )}
            >
                <div class="mx-auto flex w-full max-w-[1200px] items-center gap-4 px-4 py-2.5 sm:px-6">
                    <Link href="/events" class="flex items-center gap-2.5" aria-label={t('app.home')}>
                        <span class="grid size-8 place-items-center rounded-control bg-accent text-xs font-bold text-accent-fg">
                            FM
                        </span>
                        <span class="text-base font-semibold tracking-tight text-fg">{t('app.name')}</span>
                    </Link>

                    {/* From md up the same four destinations sit in the header; on a phone they live
                        in the thumb zone at the bottom. */}
                    <nav aria-label={t('nav.primary')} class="ml-4 hidden items-center gap-1 md:flex">
                        <For each={NAV}>
                            {(item) => (
                                <Link
                                    href={item.href}
                                    aria-current={isActive(item.href) ? 'page' : undefined}
                                    class={cx(
                                        'flex items-center gap-2 rounded-control px-3 py-2 text-sm whitespace-nowrap transition-colors',
                                        isActive(item.href)
                                            ? 'bg-accent/15 font-semibold text-accent-strong'
                                            : 'text-fg-muted hover:bg-tint hover:text-fg',
                                    )}
                                >
                                    <NavGlyph name={item.icon} />
                                    {t(item.label)}
                                </Link>
                            )}
                        </For>
                    </nav>
                </div>
            </header>

            <PushPrompt />

            {/* Degradations sit under the header, in flow: they explain stale data without blocking
                navigation — cached events stay reachable while Frigate is away. */}
            <Show when={banners().length > 0}>
                <div class="border-b border-line bg-surface/40">
                    <div class="mx-auto flex w-full max-w-[1200px] flex-col gap-2 px-4 py-2 sm:px-6">
                        <For each={banners()}>
                            {(banner) => (
                                <div
                                    class={cx(
                                        'flex flex-wrap items-center gap-2 rounded-panel border px-3 py-2.5',
                                        BANNER_STYLES[banner.tone].frame,
                                    )}
                                    role={banner.tone === 'danger' ? 'alert' : 'status'}
                                >
                                    <Badge tone={BANNER_STYLES[banner.tone].badge}>{banner.title}</Badge>
                                    <p class="text-sm text-fg-muted">{banner.detail}</p>
                                </div>
                            )}
                        </For>
                    </div>
                </div>
            </Show>

            <main
                id="main"
                tabindex="-1"
                class="mx-auto w-full max-w-[1200px] flex-1 px-4 pt-5 pb-28 sm:px-6 md:pb-10"
            >
                {props.children}
            </main>

            <nav
                aria-label={t('nav.primary')}
                class="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
            >
                <ul class="mx-auto grid max-w-[640px] grid-cols-4">
                    <For each={NAV}>
                        {(item) => (
                            <li>
                                <Link
                                    href={item.href}
                                    aria-current={isActive(item.href) ? 'page' : undefined}
                                    class={cx(
                                        'flex min-h-16 flex-col items-center justify-center gap-1 px-1 text-xs font-medium transition-colors',
                                        isActive(item.href) ? 'text-accent' : 'text-fg-muted active:text-fg',
                                    )}
                                >
                                    <span
                                        class={cx(
                                            'grid h-8 w-14 place-items-center rounded-pill transition-colors',
                                            isActive(item.href) ? 'bg-accent/18' : '',
                                        )}
                                    >
                                        <NavGlyph name={item.icon} />
                                    </span>
                                    {t(item.label)}
                                </Link>
                            </li>
                        )}
                    </For>
                </ul>
            </nav>
        </div>
    );
}
