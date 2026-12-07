import { Link } from 'inertia-adapter-solid';

import Badge from '../components/ui/Badge';
import AppLayout from '../layouts/AppLayout';
import { t } from '../i18n';

export default function About() {
    return (
        <AppLayout>
            <section class="max-w-3xl space-y-6">
                <div>
                    <Badge tone="warning">{t('about.badge')}</Badge>
                    <h1 class="mt-3 text-2xl font-semibold tracking-tight text-fg">
                        {t('about.title')}
                    </h1>
                </div>

                <ul class="space-y-2 text-sm leading-6 text-fg-muted">
                    <li>{t('about.point.laravel')}</li>
                    <li>
                        {t('about.point.solid', {
                            adapter: 'inertia-adapter-solid',
                        })}
                    </li>
                    <li>{t('about.point.links')}</li>
                    <li>{t('about.point.client')}</li>
                    <li>{t('about.point.hls')}</li>
                </ul>

                <p class="text-sm leading-6 text-fg-muted">{t('about.detail')}</p>

                <Link
                    href="/events"
                    class="inline-flex h-9 items-center rounded-control bg-accent px-4 text-sm font-medium text-accent-fg transition-colors hover:bg-accent-strong"
                >
                    {t('about.back')}
                </Link>
            </section>
        </AppLayout>
    );
}
