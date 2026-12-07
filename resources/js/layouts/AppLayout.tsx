import { Link, usePage } from 'inertia-adapter-solid';
import { For, Show, onCleanup, onMount, type JSX } from 'solid-js';

import { cx } from '../lib/classes';
import { createHealthMonitor, healthBanners, type BannerTone } from '../lib/health';
import Button from '../components/ui/Button';
import Badge from '../components/ui/Badge';
import LocaleSwitch from '../i18n/LocaleSwitch';
import { t, type MessageKey } from '../i18n';

type SharedProps = {
    name?: string;
};

const NAV: Array<{ href: string; label: MessageKey }> = [
    { href: '/events', label: 'nav.events' },
    { href: '/timeline', label: 'nav.timeline' },
    { href: '/live', label: 'nav.live' },
    { href: '/settings', label: 'nav.settings' },
];

/** The banner's frame and its badge tone; `info` is a degradation that blocks nothing. */
const BANNER_STYLES: Record<BannerTone, { frame: string; badge: 'danger' | 'warning' | 'info' }> = {
    danger: { frame: 'border-danger/40 bg-danger/8', badge: 'danger' },
    warning: { frame: 'border-warning/40 bg-warning/8', badge: 'warning' },
    info: { frame: 'border-line bg-surface/60', badge: 'info' },
};

export default function AppLayout(props: { children: JSX.Element }) {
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

            <header class="sticky top-0 z-30 border-b border-line bg-canvas/90 backdrop-blur">
                <div class="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
                    <Link href="/events" class="group flex items-center gap-2" aria-label={t('app.home')}>
                        <span class="grid size-6 place-items-center rounded-control bg-accent text-2xs font-bold text-accent-fg">
                            FM
                        </span>
                        <span class="text-sm font-semibold tracking-tight text-fg">{t('app.name')}</span>
                    </Link>

                    <nav
                        aria-label={t('nav.primary')}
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
                                    {t(item.label)}
                                </Link>
                            )}
                        </For>
                    </nav>

                    <LocaleSwitch class="ml-auto sm:ml-0" />

                    <span class="hidden truncate text-2xs tracking-[0.18em] text-fg-subtle uppercase sm:ml-auto sm:inline">
                        {page.props.name}
                    </span>
                </div>
            </header>

            {/* Degradations sit under the header, in flow: they explain stale data without blocking
                navigation — cached events stay reachable while Frigate is away. */}
            <Show when={banners().length > 0}>
                <div class="border-b border-line bg-surface/40">
                    <div class="mx-auto flex w-full max-w-[1200px] flex-col gap-2 px-4 py-2 sm:px-6">
                        <For each={banners()}>
                            {(banner) => (
                                <div
                                    class={cx(
                                        'flex flex-wrap items-center gap-2 rounded-panel border px-3 py-2',
                                        BANNER_STYLES[banner.tone].frame,
                                    )}
                                    role={banner.tone === 'danger' ? 'alert' : 'status'}
                                >
                                    <Badge tone={BANNER_STYLES[banner.tone].badge}>{banner.title}</Badge>
                                    <p class="text-xs text-fg-muted">{banner.detail}</p>
                                </div>
                            )}
                        </For>
                    </div>
                </div>
            </Show>

            <main id="main" tabindex="-1" class="mx-auto w-full max-w-[1200px] flex-1 px-4 py-6 sm:px-6">
                {props.children}
            </main>

            <footer class="mt-auto border-t border-line">
                <div class="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-3 px-4 py-3 text-xs text-fg-subtle sm:px-6">
                    <span class="font-mono">{page.url}</span>
                    <Link href="/about" class="rounded-control px-1.5 py-0.5 hover:bg-white/5 hover:text-fg">
                        {t('nav.about')}
                    </Link>
                    <div class="ml-auto flex items-center gap-1">
                        {/* SPIKE: proves Inertia history integration for PBI 001. */}
                        <Button variant="ghost" size="sm" onClick={() => window.history.back()}>
                            {t('nav.back')}
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => window.history.forward()}>
                            {t('nav.forward')}
                        </Button>
                    </div>
                </div>
            </footer>
        </div>
    );
}
