import { usePage } from 'inertia-adapter-solid';
import { Show, createSignal, onMount } from 'solid-js';

import { t } from '../i18n';
import { enablePush, pushState, syncSubscription } from '../lib/push';

import Button from './ui/Button';

type PushProps = {
    push?: { publicKey: string | null; csrfToken: string; askNow: boolean };
};

/**
 * Asks to send notifications on the page after a login, and quietly re-sends the subscription of a
 * device that already said yes. The permission prompt needs a tap on some browsers, so the ask is
 * a button, not a call from `onMount`.
 */
export default function PushPrompt() {
    const page = usePage<PushProps>();
    const [asking, setAsking] = createSignal(false);
    const [failed, setFailed] = createSignal(false);

    const publicKey = () => page.props.push?.publicKey ?? null;
    const csrfToken = () => page.props.push?.csrfToken ?? '';

    onMount(() => {
        const state = pushState(publicKey());

        if (state === 'default' && page.props.push?.askNow) {
            setAsking(true);
        } else if (state === 'granted') {
            void syncSubscription(publicKey() as string, csrfToken()).catch(() => undefined);
        }
    });

    const enable = async () => {
        setFailed(false);

        try {
            if (await enablePush(publicKey() as string, csrfToken())) {
                setAsking(false);

                return;
            }
        } catch {
            // Falls through to the message below.
        }

        setFailed(true);
    };

    return (
        <Show when={asking()}>
            <div class="border-b border-line bg-surface/40">
                <div class="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                    <div class="min-w-0 flex-1 basis-64">
                        <p class="text-sm font-medium text-fg">{t('push.title')}</p>
                        <p class="text-sm text-fg-muted">{t('push.detail')}</p>
                        <Show when={failed()}>
                            <p role="alert" class="pt-1 text-sm text-danger">
                                {t('push.failed')}
                            </p>
                        </Show>
                    </div>
                    <div class="flex gap-2">
                        <Button size="sm" onClick={() => void enable()}>
                            {t('push.enable')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
                            {t('push.later')}
                        </Button>
                    </div>
                </div>
            </div>
        </Show>
    );
}
