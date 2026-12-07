import { cleanup } from '@solidjs/testing-library';
import { afterEach } from 'vitest';

// @solidjs/testing-library only auto-cleans when a global `afterEach` exists, and this
// project keeps Vitest globals off, so unmount between tests explicitly.
afterEach(cleanup);
