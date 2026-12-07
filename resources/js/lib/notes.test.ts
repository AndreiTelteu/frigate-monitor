import { describe, expect, it } from 'vitest';

import {
    addTag,
    apiError,
    availableToAttach,
    draftNote,
    insertNote,
    removeNote,
    removeTag,
    resolveNote,
    type NoteItem,
    type TagItem,
} from './notes';

const note = (id: number, createdAt: number, body = `note ${id}`): NoteItem => ({
    id,
    body,
    createdAt,
    mine: true,
});

describe('draftNote', () => {
    it('marks the optimistic row as pending and owned by the viewer', () => {
        expect(draftNote(-1, 'checked the gate', 1_700_000_000)).toEqual({
            id: -1,
            body: 'checked the gate',
            createdAt: 1_700_000_000,
            mine: true,
            pending: true,
        });
    });
});

describe('insertNote', () => {
    it('keeps the list in the server order: oldest first', () => {
        const list = insertNote([], note(9, 300));

        expect(insertNote(list, note(3, 100)).map((entry) => entry.id)).toEqual([3, 9]);
        expect(insertNote(list, note(4, 400)).map((entry) => entry.id)).toEqual([9, 4]);
    });

    it('breaks a timestamp tie by id and leaves the input untouched', () => {
        const list = [note(7, 100)];
        const next = insertNote(list, note(2, 100));

        expect(next.map((entry) => entry.id)).toEqual([2, 7]);
        expect(list.map((entry) => entry.id)).toEqual([7]);
    });
});

describe('resolveNote', () => {
    it('replaces the draft with the stored row instead of showing both', () => {
        const draft = draftNote(-1, 'checked the gate', 100);
        const list = insertNote([note(4, 90)], draft);
        const resolved = resolveNote(list, draft.id, note(12, 100, 'checked the gate'));

        expect(resolved.map((entry) => entry.id)).toEqual([4, 12]);
        expect(resolved.every((entry) => !entry.pending)).toBe(true);
    });
});

describe('removeNote', () => {
    it('drops only the requested note, which is also the rollback of a failed create', () => {
        const list = [note(1, 100), note(2, 200)];

        expect(removeNote(list, 1).map((entry) => entry.id)).toEqual([2]);
        expect(removeNote(list, 99)).toHaveLength(2);
    });
});

const tag = (id: number, name: string, color: string | null = null): TagItem => ({
    id,
    name,
    color,
});

describe('tag lists', () => {
    it('adds a tag once and replaces it with the stored colour on a second pass', () => {
        const attached = addTag([], tag(-1, 'delivery', '#ff8800'));

        expect(addTag(attached, tag(-1, 'delivery', '#00aa88'))).toEqual([
            tag(-1, 'delivery', '#00aa88'),
        ]);
    });

    it('removes a tag and tolerates one that is already gone', () => {
        const list = [tag(1, 'delivery'), tag(2, 'checked')];

        expect(removeTag(list, 1).map((entry) => entry.name)).toEqual(['checked']);
        expect(removeTag(list, 99)).toHaveLength(2);
    });

    it('offers only the catalogue entries the event does not carry yet', () => {
        const catalogue = [tag(1, 'delivery'), tag(2, 'checked'), tag(3, 'escalated')];

        expect(availableToAttach(catalogue, [tag(2, 'checked')]).map((entry) => entry.id)).toEqual([
            1, 3,
        ]);
        expect(availableToAttach(catalogue, catalogue)).toEqual([]);
    });
});

describe('apiError', () => {
    it('prefers the app error envelope, then a validation message', () => {
        expect(
            apiError({ error: { message: 'That tag belongs to another server.' } }, 422),
        ).toBe('That tag belongs to another server.');
        expect(apiError({ message: 'The body field is required.' }, 422)).toBe(
            'The body field is required.',
        );
    });

    it('translates a stable server code instead of showing its English message', () => {
        expect(
            apiError(
                { error: { code: 'invalid_query', message: 'The query parameters are invalid.' } },
                422,
            ),
        ).toBe('The filters in this address are not valid. Adjust them and try again.');
    });

    it('falls back to the status when the body has nothing readable', () => {
        expect(apiError(null, 500)).toBe('The request failed with status 500.');
        expect(apiError({ error: { message: '  ' } }, 419)).toBe(
            'The request failed with status 419.',
        );
    });
});
