import { For } from 'solid-js';

import Button from '../components/ui/Button';
import { cx } from '../lib/classes';

import { LOCALES, chooseLocale, locale, t, type Locale, type MessageKey } from './index';

function languageName(code: Locale): string {
    return t(`language.${code}` as MessageKey);
}

/**
 * The shell's language switch: two pressed-state buttons, so it is operable by keyboard, announced
 * by screen readers (`aria-pressed`) and needs no reload — the locale signal re-renders every
 * `t()` that is on screen.
 */
export default function LocaleSwitch(props: { class?: string }) {
    return (
        <div
            role="group"
            aria-label={t('language.label')}
            class={cx('flex items-center gap-1', props.class)}
        >
            <For each={LOCALES}>
                {(code) => (
                    <Button
                        size="sm"
                        variant={locale() === code ? 'secondary' : 'ghost'}
                        aria-pressed={locale() === code ? 'true' : 'false'}
                        aria-label={t('language.switchTo', { language: languageName(code) })}
                        onClick={() => chooseLocale(code)}
                    >
                        {code.toUpperCase()}
                    </Button>
                )}
            </For>
        </div>
    );
}
