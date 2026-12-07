/**
 * The review page's notes/tags contract and the small decisions its panels make.
 *
 * Every mutation is optimistic: the page shows the row it is about to save, then replaces it with
 * whatever the server stored, or removes it again when the request fails. These helpers keep that
 * dance pure, so the ordering and de-duplication rules are testable without a DOM.
 */

export type NoteItem = {
    id: number;
    body: string;
    /** Epoch seconds, like the server sends. */
    createdAt: number;
    /** The signed-in user wrote it, so the panel may delete it. */
    mine?: boolean;
    /** The note exists only on this page until the server confirms it. */
    pending?: boolean;
};

export type TagItem = {
    id: number;
    name: string;
    color: string | null;
};

/** A note shown before its request returns. Negative ids cannot collide with a stored row. */
export function draftNote(id: number, body: string, createdAt: number): NoteItem {
    return { id, body, createdAt, mine: true, pending: true };
}

/** Put a note where the server would: oldest first, with the id breaking ties. */
export function insertNote(notes: readonly NoteItem[], note: NoteItem): NoteItem[] {
    return [...notes, note].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
}

/** Swap a draft for the stored row, keeping the list in server order. */
export function resolveNote(
    notes: readonly NoteItem[],
    draftId: number,
    saved: NoteItem,
): NoteItem[] {
    return insertNote(
        notes.filter((note) => note.id !== draftId),
        saved,
    );
}

export function removeNote(notes: readonly NoteItem[], id: number): NoteItem[] {
    return notes.filter((note) => note.id !== id);
}

/** Add or replace a tag by id, so an optimistic row and the stored row are one entry. */
export function addTag(tags: readonly TagItem[], tag: TagItem): TagItem[] {
    const existing = tags.findIndex((entry) => entry.id === tag.id);

    if (existing === -1) {
        return [...tags, tag];
    }

    return tags.map((entry) => (entry.id === tag.id ? tag : entry));
}

export function removeTag(tags: readonly TagItem[], id: number): TagItem[] {
    return tags.filter((tag) => tag.id !== id);
}

/** The catalogue minus what is already on the event, in the server's name order. */
export function availableToAttach(
    catalogue: readonly TagItem[],
    attached: readonly TagItem[],
): TagItem[] {
    const attachedIds = new Set(attached.map((tag) => tag.id));

    return catalogue.filter((tag) => !attachedIds.has(tag.id));
}

/**
 * The message to show for a failed write: the app's `{ error: { message } }`, the validation
 * payload's `message`, or the fallback with the status the browser saw.
 */
export function apiError(body: unknown, status: number, fallback: string): string {
    if (body && typeof body === 'object') {
        const error = (body as { error?: { message?: unknown } }).error;
        const message = (body as { message?: unknown }).message;

        if (error && typeof error.message === 'string' && error.message.trim() !== '') {
            return error.message;
        }

        if (typeof message === 'string' && message.trim() !== '') {
            return message;
        }
    }

    return `${fallback} (status ${status}).`;
}
