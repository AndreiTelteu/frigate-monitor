/**
 * The review page's decisions, without a browser: which event is next, whether it needs a new
 * manifest, and where inside the current manifest it starts.
 *
 * The "twenty consecutive Next" acceptance criterion is asserted here as a deterministic property
 * of `planNavigation`: every move reports `in-range`, which is the only path that writes
 * `video.currentTime` and touches neither `src` nor `startAt` — so no new Hls instance can be
 * created. A timing assertion would measure the machine, not the product.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { mergeRanges, type MergedRange } from '../../lib/ranges';
import type { TimelineClip } from '../../lib/vod';

import {
    durationLabel,
    eventIdFromUrl,
    eventSeek,
    eventUrl,
    forgetReview,
    markerById,
    planNavigation,
    playingEventAt,
    EVENT_LEAD_SECONDS,
    replaceEventUrl,
    reviewFor,
    seekOffset,
    timelineUrl,
    warmReview,
    SEEK_CUSHION_SECONDS,
    type ReviewMarker,
} from './detail';

const SPAN = [{ start_time: 0, end_time: 100_000 }];
const OPTIONS = { pad: 4, maxGap: 20, maxLength: 7_200, now: 0 };

/** Events 10 s long, 30 s apart: 20 s of air between them, inside the merge limit. */
function cluster(count: number, firstStart = 1_000, prefix = 'e'): ReviewMarker[] {
    return Array.from({ length: count }, (_, index) => {
        const start = firstStart + index * 30;

        return {
            id: `${prefix}${index}`,
            start_time: start,
            end_time: start + 10,
            label: 'person',
        };
    });
}

function rangesFor(markers: ReviewMarker[]): MergedRange[] {
    return mergeRanges(
        markers.map((marker) => ({ start_time: marker.start_time, end_time: marker.end_time })),
        SPAN,
        OPTIONS,
    );
}

function clip(start: number, duration: number): TimelineClip {
    return { start_time: start, end_time: start + duration / 1000, duration };
}

describe('eventIdFromUrl', () => {
    it('reads the last path segment', () => {
        expect(eventIdFromUrl('/events/1796379544.703305-lsyqwz')).toBe('1796379544.703305-lsyqwz');
        expect(eventIdFromUrl('/events/abc/?x=1')).toBe('abc');
        expect(eventIdFromUrl('/events/abc#player')).toBe('abc');
    });

    it('decodes the segment and survives a malformed escape', () => {
        expect(eventIdFromUrl('/events/a%2Fb')).toBe('a/b');
        expect(eventIdFromUrl('/events/100%')).toBe('100%');
        expect(eventIdFromUrl('/events')).toBe('events');
    });
});

describe('eventUrl', () => {
    it('encodes the identifier so the route matches on reload', () => {
        expect(eventUrl('a/b')).toBe('/events/a%2Fb');
        expect(eventUrl('1796379544.703305-lsyqwz')).toBe('/events/1796379544.703305-lsyqwz');
    });
});

describe('timelineUrl', () => {
    it('opens the timeline on the event, with the wall-clock second it started', () => {
        expect(timelineUrl('curte', 1_796_379_544.703, 'evt-1')).toBe(
            '/timeline?camera=curte&at=1796379544&event=evt-1',
        );
    });

    it('encodes a camera name so the query stays one parameter', () => {
        expect(timelineUrl('front door', 100, 'a/b')).toBe(
            '/timeline?camera=front+door&at=100&event=a%2Fb',
        );
    });
});

describe('durationLabel', () => {
    it('gives tenths of a second for short events', () => {
        expect(durationLabel(100, 112.4)).toBe('12.4 s');
        expect(durationLabel(100, 100)).toBe('0.0 s');
    });

    it('gives minutes and hours for long ones', () => {
        expect(durationLabel(100, 175)).toBe('1 min 15 s');
        expect(durationLabel(0, 3_725)).toBe('1 h 2 min');
    });

    it('says an open event is in progress instead of inventing an end', () => {
        expect(durationLabel(100, null)).toBe('in progress');
    });

    it('never reports a negative duration', () => {
        expect(durationLabel(200, 100)).toBe('0.0 s');
    });
});

describe('seekOffset', () => {
    it('is the manifest offset of the event start plus the cushion', () => {
        const clips = [clip(100, 10_000), clip(110, 10_000)];

        expect(seekOffset(105, clips)).toBeCloseTo(5 + SEEK_CUSHION_SECONDS, 6);
        expect(seekOffset(100, clips)).toBeCloseTo(SEEK_CUSHION_SECONDS, 6);
    });

    it('adds the keyframe lead-in of the first clip', () => {
        // The clip is 1 s of media longer than its wall window: the lead-in precedes start_time.
        const clips: TimelineClip[] = [{ start_time: 100, end_time: 110, duration: 11_000 }];

        expect(seekOffset(105, clips)).toBeCloseTo(6 + SEEK_CUSHION_SECONDS, 6);
    });

    it('never returns a negative offset', () => {
        const clips = [clip(100, 10_000)];

        expect(seekOffset(90, clips)).toBe(SEEK_CUSHION_SECONDS);
    });
});

describe('eventSeek', () => {
    it('starts the lead-in seconds before the event (the lead-in replaces the cushion)', () => {
        const clips = [clip(100, 60_000)];

        expect(eventSeek(130, clips)).toBeCloseTo(30 - EVENT_LEAD_SECONDS, 6);
    });

    it('never goes before the start of the manifest', () => {
        const clips = [clip(100, 60_000)];

        expect(eventSeek(101, clips)).toBe(0);
        expect(eventSeek(50, clips)).toBe(0);
    });
});

describe('playingEventAt', () => {
    const markers: ReviewMarker[] = [
        { id: 'a', start_time: 100, end_time: 110, label: 'person' },
        { id: 'b', start_time: 118, end_time: 130, label: 'person' },
    ];

    it('gives the lead-in to the event it leads into, not the one before it', () => {
        // Playback of `b` starts at 118 - 4 = 114: past a's end + 2 s review threshold (112).
        expect(playingEventAt(markers, 114)?.id).toBe('b');
        expect(playingEventAt(markers, 111)?.id).toBe('a');
    });

    it('keeps the current event until the next one is within the lead-in', () => {
        expect(playingEventAt(markers, 105)?.id).toBe('a');
        expect(playingEventAt(markers, 90)).toBeNull();
    });
});

describe('planNavigation', () => {
    it('keeps an event inside the loaded range as an in-range seek', () => {
        const markers = cluster(3);
        const ranges = rangesFor(markers);

        expect(ranges).toHaveLength(1);
        expect(planNavigation(markers, ranges, 0, 'e0', 1)).toEqual({
            kind: 'in-range',
            event: markers[1],
            rangeIndex: 0,
        });
        expect(planNavigation(markers, ranges, 0, 'e1', -1)).toEqual({
            kind: 'in-range',
            event: markers[0],
            rangeIndex: 0,
        });
    });

    it('loads the next manifest when the target belongs to another range', () => {
        const markers = [...cluster(2, 1_000), ...cluster(2, 5_000)];
        const ranges = rangesFor(markers);

        expect(ranges).toHaveLength(2);

        const plan = planNavigation(markers, ranges, 0, 'e1', 1);

        expect(plan).toEqual({ kind: 'cross-range', event: markers[2], rangeIndex: 1 });
    });

    it('reports the ends of the list and an event without a recording', () => {
        const markers: ReviewMarker[] = [
            // Before the recorded span, so the merge drops it.
            { id: 'hole', start_time: -50, end_time: -45, label: 'person' },
            ...cluster(2, 1_000),
        ];
        const ranges = rangesFor(markers);

        expect(planNavigation(markers, ranges, null, 'e0', -1)).toEqual({
            kind: 'unrecorded',
            event: markers[0],
        });
        expect(planNavigation(markers, ranges, 0, 'hole', -1)).toEqual({ kind: 'none' });
        expect(planNavigation(markers, ranges, 0, 'e1', 1)).toEqual({ kind: 'none' });
        expect(planNavigation(markers, ranges, 0, 'missing', 1)).toEqual({ kind: 'none' });
        expect(planNavigation([], [], null, 'e0', 1)).toEqual({ kind: 'none' });
    });

    it('merges once the padding closes the gap', () => {
        const markers: ReviewMarker[] = [
            { id: 'first', start_time: 1_000, end_time: 1_010, label: 'person' },
            { id: 'second', start_time: 1_038, end_time: 1_048, label: 'person' },
        ];
        const ranges = rangesFor(markers);
        const plan = planNavigation(markers, ranges, 0, 'first', 1);

        // 28 s of air between the events, 20 s between their padded pieces.
        expect(ranges).toHaveLength(1);
        expect(ranges[0].start).toBe(996);
        expect(ranges[0].end).toBe(1_052);
        expect(plan.kind).toBe('in-range');
    });

    it('keeps twenty consecutive Next moves on one manifest', () => {
        const markers = cluster(20);
        const ranges = rangesFor(markers);

        // All twenty events merge: 20 s gaps, 20 s limit, 4 s of padding on each side.
        expect(ranges).toHaveLength(1);

        let current = 'e0';

        for (let step = 1; step < 20; step += 1) {
            const plan = planNavigation(markers, ranges, 0, current, 1);

            expect(plan.kind).toBe('in-range');

            if (plan.kind !== 'in-range') {
                throw new Error('unreachable');
            }

            expect(plan.event.id).toBe(`e${step}`);
            current = plan.event.id;
        }

        expect(planNavigation(markers, ranges, 0, current, 1)).toEqual({ kind: 'none' });
    });

    it('switches manifests once when a day splits into ranges', () => {
        const markers = [...cluster(10, 1_000, 'a'), ...cluster(10, 9_000, 'b')];
        const ranges = rangesFor(markers);

        expect(ranges).toHaveLength(2);

        let switches = 0;
        let current = 'a0';
        let currentRange = 0;

        for (let step = 1; step < markers.length; step += 1) {
            const plan = planNavigation(markers, ranges, currentRange, current, 1);

            if (plan.kind === 'cross-range') {
                switches += 1;
            }

            if (plan.kind === 'in-range' || plan.kind === 'cross-range') {
                current = plan.event.id;
                currentRange = plan.rangeIndex;
            }
        }

        expect(switches).toBe(1);
    });
});

describe('markerById', () => {
    it('finds the current event and reports a missing one', () => {
        const markers = cluster(2);

        expect(markerById(markers, 'e1')?.start_time).toBe(1_030);
        expect(markerById(markers, 'nope')).toBeNull();
    });
});

describe('replaceEventUrl', () => {
    it('replaces the history entry instead of pushing one', () => {
        const replace = vi.spyOn(window.history, 'replaceState');

        replaceEventUrl('abc/def');

        expect(replace).toHaveBeenCalledTimes(1);
        expect(replace.mock.calls[0][2]).toBe('/events/abc%2Fdef');
        expect(window.location.pathname).toBe('/events/abc%2Fdef');

        replace.mockRestore();
    });

    it('keeps the Inertia page in history.state pointing at the event that plays', () => {
        const replace = vi.spyOn(window.history, 'replaceState');
        const state = { page: { url: '/events/opened-first', component: 'Events/Show' } };

        window.history.replaceState(state, '');
        replaceEventUrl('opened-first-later');

        const next = window.history.state as { page: { url: string; component: string } };

        expect(next.page.url).toBe('/events/opened-first-later');
        expect(next.page.component).toBe('Events/Show');
        expect(window.location.pathname).toBe('/events/opened-first-later');

        replace.mockRestore();
        window.history.replaceState(null, '', '/');
    });
});

describe('reviewFor', () => {
    const body = { hlsUrl: '/frigate/vod/curte/start/1/end/2/index-v1.m3u8' };

    const answer = () => new Response(JSON.stringify(body), { status: 200 });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        forgetReview('a');
        forgetReview('b');
    });

    it('shares one request between a warm-up and the page that follows it', async () => {
        const fetcher = vi.fn(async () => answer());
        vi.stubGlobal('fetch', fetcher);

        warmReview('a');
        const review = await reviewFor('a');

        expect(review.hlsUrl).toBe(body.hlsUrl);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(fetcher.mock.calls[0]).toEqual([
            '/api/events/a/playback',
            expect.objectContaining({ credentials: 'same-origin' }),
        ]);
    });

    it('asks again once the server would have recomputed the answer', async () => {
        vi.useFakeTimers();
        const fetcher = vi.fn(async () => answer());
        vi.stubGlobal('fetch', fetcher);

        await reviewFor('a');
        vi.advanceTimersByTime(9_000);
        await reviewFor('a');
        expect(fetcher).toHaveBeenCalledTimes(1);

        vi.advanceTimersByTime(2_000);
        await reviewFor('a');
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('keeps events apart and forgets on request', async () => {
        const fetcher = vi.fn(async () => answer());
        vi.stubGlobal('fetch', fetcher);

        await reviewFor('a');
        await reviewFor('b');
        expect(fetcher).toHaveBeenCalledTimes(2);

        forgetReview('a');
        await reviewFor('a');
        expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it('does not keep a failure, so a retry reaches the network', async () => {
        const fetcher = vi
            .fn()
            .mockResolvedValueOnce(new Response('{"error":{"message":"down"}}', { status: 502 }))
            .mockResolvedValueOnce(answer());
        vi.stubGlobal('fetch', fetcher);

        await expect(reviewFor('a')).rejects.toThrow();
        await expect(reviewFor('a')).resolves.toMatchObject({ hlsUrl: body.hlsUrl });
        expect(fetcher).toHaveBeenCalledTimes(2);
    });
});