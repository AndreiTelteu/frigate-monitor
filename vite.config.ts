import inertia from '@inertiajs/vite';
import tailwindcss from '@tailwindcss/vite';
import inertiaSolidFramework from 'inertia-adapter-solid/vite';
import laravel from 'laravel-vite-plugin';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
    plugins: [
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
});
