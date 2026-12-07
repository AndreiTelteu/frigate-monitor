import { describe, expect, it } from 'vitest';

import { clipFileName, safeFileStem, sharedPosition, shareUrl } from './share';

const EVENT = '1796379544.703305-lsyqwz';

describe('shareUrl', () => {
    it('copies the playhead as epoch seconds next to the event id', () => {
        expect(shareUrl(EVENT, 1796379547.9)).toBe(
            `/events/${EVENT}?at=1796379547&event=${EVENT}`,
        );
    });

    it('round-trips through the URL reader', () => {
        const position = sharedPosition(shareUrl(EVENT, 1796379547.9));

        expect(position).toEqual({ eventId: EVENT, at: 1796379547 });
    });

    it('percent-encodes an event id that is not URL-safe', () => {
        const url = shareUrl('a b/c?d', 10);

        expect(url).toBe('/events/a%20b%2Fc%3Fd?at=10&event=a+b%2Fc%3Fd');
        expect(sharedPosition(url)).toEqual({ eventId: 'a b/c?d', at: 10 });
    });

    it('ignores a missing or malformed at instead of seeking to nonsense', () => {
        expect(sharedPosition(`/events/${EVENT}?event=${EVENT}`).at).toBeNull();
        expect(sharedPosition(`/events/${EVENT}?at=NaN&event=${EVENT}`).at).toBeNull();
        expect(sharedPosition(`/events/${EVENT}?at=-5&event=${EVENT}`).at).toBeNull();
        expect(sharedPosition(`/events/${EVENT}?at=0&event=${EVENT}`).at).toBeNull();
    });

    it('does not read a position out of the fragment', () => {
        expect(sharedPosition('/events/x#at=10&event=x').at).toBeNull();
    });
});

describe('clipFileName', () => {
    it('names the download after the camera and the event start', () => {
        expect(clipFileName('curte', 1796379544.703305)).toBe('curte_1796379544.mp4');
    });

    it('keeps a hostile camera name inside the download directory', () => {
        for (const camera of ['../evil/cam', '..\\evil\\cam', '../../etc/passwd']) {
            const name = clipFileName(camera, 100);

            expect(name).not.toContain('/');
            expect(name).not.toContain('\\');
            expect(name).not.toContain('..');
            expect(name.endsWith('_100.mp4')).toBe(true);
        }
    });

    it('falls back to a plain name when the camera has no usable characters', () => {
        expect(clipFileName('..', 100)).toBe('camera_100.mp4');
        expect(clipFileName('', 100)).toBe('camera_100.mp4');
    });
});

describe('safeFileStem', () => {
    it('replaces every unsafe character one for one', () => {
        expect(safeFileStem('../evil/..\\cam')).toBe('___evil____cam');
    });
});
