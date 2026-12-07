import { usePage } from 'inertia-adapter-solid';

import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { t } from '../../i18n';

type LoginProps = {
    csrfToken?: string;
    email?: string | null;
    errors?: Record<string, string | undefined>;
};

export default function Login() {
    const page = usePage<LoginProps>();
    const error = () => page.props.errors?.email;

    return (
        <main class="grid min-h-screen place-items-center bg-canvas px-4 py-10 text-fg">
            <section class="w-full max-w-sm rounded-panel border border-line bg-surface p-6">
                <div class="mb-6 space-y-1">
                    <span class="grid size-8 place-items-center rounded-control bg-accent text-xs font-bold text-accent-fg">
                        FM
                    </span>
                    <h1 class="pt-2 text-lg font-semibold tracking-tight">{t('auth.title')}</h1>
                    <p class="text-sm text-fg-muted">{t('auth.detail')}</p>
                </div>

                <form method="post" action="/login" class="space-y-4">
                    <input type="hidden" name="_token" value={page.props.csrfToken ?? ''} />

                    <div class="space-y-1.5">
                        <label for="email" class="block text-xs font-medium text-fg-muted">
                            {t('auth.email')}
                        </label>
                        <Input
                            id="email"
                            name="email"
                            type="email"
                            autocomplete="username"
                            required
                            value={page.props.email ?? ''}
                            invalid={Boolean(error())}
                        />
                    </div>

                    <div class="space-y-1.5">
                        <label for="password" class="block text-xs font-medium text-fg-muted">
                            {t('auth.password')}
                        </label>
                        <Input
                            id="password"
                            name="password"
                            type="password"
                            autocomplete="current-password"
                            required
                            invalid={Boolean(error())}
                        />
                    </div>

                    {error() && (
                        <p role="alert" class="text-sm text-danger">
                            {error()}
                        </p>
                    )}

                    <Button type="submit" class="w-full">
                        {t('auth.submit')}
                    </Button>
                </form>
            </section>
        </main>
    );
}
