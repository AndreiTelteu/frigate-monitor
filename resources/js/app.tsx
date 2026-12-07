import '../css/app.css';
import { createInertiaApp, router } from 'inertia-adapter-solid';

void createInertiaApp({
    progress: {
        color: '#8b7cff',
    },
});

// The service worker is empty; registering it is what lets the browser offer "Install app".
if (import.meta.env.PROD && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    });
}

if (import.meta.env.DEV && typeof document !== 'undefined') {
    document.addEventListener('laravel:restarted', (event) => {
        event.preventDefault();
        router.reload();
    });
}
