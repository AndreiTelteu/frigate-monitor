/**
 * Web Push from the browser's side: subscribe this device and tell the server, or forget it.
 *
 * The server owns the VAPID key and the stored subscriptions; this module only turns the
 * browser's `PushSubscription` into the two requests `/push-subscriptions` understands. Browsers
 * allow the permission prompt only after a tap on some of them (iOS), so asking is a separate step
 * from syncing a subscription that is already allowed.
 */

export type PushState = 'unsupported' | 'unconfigured' | 'denied' | 'default' | 'granted';

const SYNCED_AT_KEY = 'frigate-monitor.push.synced-at';

/** A device that is already subscribed refreshes its keys at most this often. */
export const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The VAPID public key is base64url; `pushManager.subscribe` wants the bytes. */
export function applicationServerKey(publicKey: string): Uint8Array<ArrayBuffer> {
    const padded = (publicKey + '='.repeat((4 - (publicKey.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));

    for (let index = 0; index < raw.length; index += 1) {
        bytes[index] = raw.charCodeAt(index);
    }

    return bytes;
}

export function pushState(publicKey: string | null | undefined): PushState {
    if (
        typeof window === 'undefined' ||
        !('serviceWorker' in navigator) ||
        !('PushManager' in window) ||
        !('Notification' in window)
    ) {
        return 'unsupported';
    }

    return publicKey ? Notification.permission : 'unconfigured';
}

export function syncDue(lastSyncedAt: number | null, now: number): boolean {
    return lastSyncedAt === null || now - lastSyncedAt >= SYNC_INTERVAL_MS;
}

function readSyncedAt(): number | null {
    try {
        const value = Number(window.localStorage.getItem(SYNCED_AT_KEY));

        return Number.isFinite(value) && value > 0 ? value : null;
    } catch {
        return null;
    }
}

function writeSyncedAt(now: number): void {
    try {
        window.localStorage.setItem(SYNCED_AT_KEY, String(now));
    } catch {
        // Private mode: the next page just syncs again.
    }
}

async function send(method: 'POST' | 'DELETE', body: unknown, csrfToken: string): Promise<void> {
    const response = await fetch('/push-subscriptions', {
        method,
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(body),
    });

    if (!response.ok) {
        throw new Error(`/push-subscriptions answered ${response.status}`);
    }
}

/**
 * Subscribe this device (when permission is granted) and send the subscription to the server.
 * `force` skips the once-a-day throttle for a tap on "Enable".
 */
export async function syncSubscription(publicKey: string, csrfToken: string, force = false): Promise<boolean> {
    if (pushState(publicKey) !== 'granted') {
        return false;
    }

    const now = Date.now();

    if (!force && !syncDue(readSyncedAt(), now)) {
        return true;
    }

    const registration = await navigator.serviceWorker.ready;
    const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: applicationServerKey(publicKey),
        }));

    await send('POST', subscription.toJSON(), csrfToken);
    writeSyncedAt(now);

    return true;
}

/** The tap on "Enable": ask the browser, then subscribe if the answer is yes. */
export async function enablePush(publicKey: string, csrfToken: string): Promise<boolean> {
    if (pushState(publicKey) === 'unsupported' || pushState(publicKey) === 'unconfigured') {
        return false;
    }

    if ((await Notification.requestPermission()) !== 'granted') {
        return false;
    }

    return syncSubscription(publicKey, csrfToken, true);
}
