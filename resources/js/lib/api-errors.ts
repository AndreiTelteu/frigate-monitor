/**
 * The API's error envelope, read once for every JSON call in the app.
 *
 * The server answers `{ "error": { "code": "invalid_query", "message": "...", "details": ... } }`
 * for its own failures and `{ "message": "...", "errors": { field: [message] } }` for validation.
 * A stable `code` is what the UI translates, so the wording of the server's English message never
 * leaks into a Romanian page; without a code the server's message (a validation detail the reader
 * needs) is shown as-is.
 */

import { t, type MessageKey } from '../i18n';

const CODE_MESSAGES: Record<string, MessageKey> = {
    invalid_query: 'errors.code.invalid_query',
    unauthorized: 'errors.code.unauthorized',
    forbidden: 'errors.code.forbidden',
    not_found: 'errors.code.not_found',
    upstream: 'errors.code.upstream',
    timeout: 'errors.code.timeout',
    unreachable: 'errors.code.unreachable',
    bad_response: 'errors.code.bad_response',
    invalid_config: 'errors.code.invalid_config',
    rate_limited: 'errors.code.rate_limited',
};

type ErrorBody = {
    error?: { code?: unknown; message?: unknown };
    message?: unknown;
    errors?: unknown;
};

function body(value: unknown): ErrorBody | null {
    return value && typeof value === 'object' ? (value as ErrorBody) : null;
}

/** The stable code the server sent, when it sent one. */
export function apiErrorCode(value: unknown): string | null {
    const code = body(value)?.error?.code;

    return typeof code === 'string' && code.trim() !== '' ? code : null;
}

function firstFieldMessage(errors: unknown): string | null {
    if (!errors || typeof errors !== 'object') {
        return null;
    }

    for (const messages of Object.values(errors as Record<string, unknown>)) {
        if (Array.isArray(messages) && typeof messages[0] === 'string' && messages[0].trim() !== '') {
            return messages[0];
        }
    }

    return null;
}

/**
 * The message to show for a failed request: the translated code, else the server's own message,
 * else a translated status line.
 */
export function apiErrorMessage(
    value: unknown,
    status: number,
    fallback: MessageKey = 'errors.requestFailed',
): string {
    const code = apiErrorCode(value);

    if (code !== null && CODE_MESSAGES[code]) {
        return t(CODE_MESSAGES[code]);
    }

    const payload = body(value);
    const direct = payload?.error?.message;

    if (typeof direct === 'string' && direct.trim() !== '') {
        return direct;
    }

    const field = firstFieldMessage(payload?.errors);

    if (field !== null) {
        return field;
    }

    if (typeof payload?.message === 'string' && payload.message.trim() !== '') {
        return payload.message;
    }

    return t(fallback, { status });
}
