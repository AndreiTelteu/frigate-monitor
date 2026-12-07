import { cleanup } from '@solidjs/testing-library';
import { afterEach, beforeEach } from 'vitest';

import { applyLocale } from '../i18n';

// @solidjs/testing-library only auto-cleans when a global `afterEach` exists, and this
// project keeps Vitest globals off, so unmount between tests explicitly.
afterEach(cleanup);

// The app ships Romanian as its default; the existing component tests assert behaviour by its
// English wording, so each test starts in English with an empty preference store. The i18n tests
// switch languages themselves (they are the ones that cover Romanian).
beforeEach(() => {
    try {
        window.localStorage.clear();
    } catch {
        // A blocked storage is a missing preference, exactly as in the app.
    }

    applyLocale('en');
});
