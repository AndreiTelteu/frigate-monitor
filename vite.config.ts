import inertia from '@inertiajs/vite';
import tailwindcss from '@tailwindcss/vite';
import inertiaSolidFramework from 'inertia-adapter-solid/vite';
import laravel from 'laravel-vite-plugin';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
    // Vitest runs with mode `test`. The Laravel/Inertia plugins only matter for a real
    // build, and vite-plugin-solid must run without `ssr` so tests get the client
    // runtime (and its jsdom/browser condition) instead of the server renderer.
    const testing = mode === 'test';

    return {
        plugins: testing
            ? [solid()]
            : [
                  laravel({
                      input: 'resources/js/app.tsx',
                      refresh: ['resources/views/**'],
                      // The Rust server uses HTTP by default.
                      detectTls: false,
                  }),
                  inertia({
                      frameworks: inertiaSolidFramework,
                      // The spike renders client-side only; SSR is not part of PBI 001.
                      ssr: false,
                  }),
                  solid({ ssr: true }),
                  tailwindcss(),
              ],
        server: {
            host: 'localhost',
            // The app writes to storage/ and Cargo to target/: neither is a change to the frontend.
            watch: { ignored: ['**/storage/**', '**/target/**'] },
        },
        test: {
            environment: 'jsdom',
            setupFiles: ['./resources/js/test/setup.ts'],
            include: ['resources/js/**/*.test.ts', 'resources/js/**/*.test.tsx'],
        },
    };
});
