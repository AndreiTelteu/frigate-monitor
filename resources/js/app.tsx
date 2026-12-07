import '../css/app.css';
import { createInertiaApp, router } from 'inertia-adapter-solid';

void createInertiaApp({
    progress: {
        color: '#0ea5e9',
    },
});

if (import.meta.env.DEV && typeof document !== 'undefined') {
    document.addEventListener('laravel:restarted', (event) => {
        event.preventDefault();
        router.reload();
    });
}
