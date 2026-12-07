import { Link, usePage } from 'inertia-adapter-solid';

import Badge from '../../components/ui/Badge';
import EmptyState from '../../components/ui/EmptyState';
import AppLayout from '../../layouts/AppLayout';

type Props = {
    name?: string;
};

/**
 * Minimal destination for a grid card so `/events/:id` never 404s.
 *
 * Replaced by the real detail page in PBI 016 (player, neighbours, metadata) and PBI 019
 * (notes and tags). It renders the id from the URL only, because the route has no handler yet.
 */
export default function Show() {
    const page = usePage<Props>();

    const id = () => {
        const path = page.url.split('?')[0];

        return decodeURIComponent(path.split('/').filter(Boolean).pop() ?? '');
    };

    return (
        <AppLayout>
            <section class="space-y-4">
                <div class="flex flex-wrap items-center gap-2">
                    <h1 class="text-2xl font-semibold tracking-tight text-fg">Event detail</h1>
                    <Badge tone="warning">placeholder</Badge>
                </div>

                <EmptyState
                    title="The detail page is not built yet"
                    description="This route exists so the grid can navigate with preserved scroll state. PBI 016 adds the player and neighbours; PBI 019 adds notes and tags."
                    action={
                        <Link
                            href="/events"
                            preserveState
                            class="rounded-control border border-line-strong bg-surface-raised px-3 py-1.5 text-sm text-fg hover:bg-surface-overlay"
                        >
                            ← Back to events
                        </Link>
                    }
                >
                    <p class="font-mono text-xs text-fg-subtle">{id()}</p>
                </EmptyState>
            </section>
        </AppLayout>
    );
}
