import { describe, expect, it } from 'vitest';

import {
    HOVER_PREVIEW_ENABLED,
    PRIORITY_THUMBNAILS,
    hasPriority,
    previewUrl,
    thumbnailUrl,
} from './thumbnails';

const ID = '1796379544.703305-lsyqwz';

describe('thumbnailUrl', () => {
    it('builds the same-origin proxy path for an event id', () => {
        expect(thumbnailUrl(ID)).toBe(`/frigate/api/events/${ID}/thumbnail.webp`);
    });

    it('normalises the id instead of trusting the payload', () => {
        expect(thumbnailUrl(`  ${ID}  `)).toBe(`/frigate/api/events/${ID}/thumbnail.webp`);
        expect(thumbnailUrl('')).toBe('');
        expect(thumbnailUrl('   ')).toBe('');
    });

    it('keeps the id a single path segment', () => {
        expect(thumbnailUrl('a/b c')).toBe('/frigate/api/events/a%2Fb%20c/thumbnail.webp');
    });
});

describe('previewUrl', () => {
    it('points at the GIF preview for the same event', () => {
        expect(previewUrl(ID)).toBe(`/frigate/api/events/${ID}/preview.gif`);
        expect(previewUrl(' ')).toBe('');
    });
});

describe('hasPriority', () => {
    it('marks exactly the first four cards', () => {
        expect(PRIORITY_THUMBNAILS).toBe(4);

        for (let index = 0; index < PRIORITY_THUMBNAILS; index += 1) {
            expect(hasPriority(index)).toBe(true);
        }

        expect(hasPriority(PRIORITY_THUMBNAILS)).toBe(false);
        expect(hasPriority(-1)).toBe(false);
    });
});

describe('hover previews', () => {
    it('stay off until the settings PBI turns them on', () => {
        expect(HOVER_PREVIEW_ENABLED).toBe(false);
    });
});
