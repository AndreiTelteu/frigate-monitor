/**
 * The browser seek math must agree with the Rust implementation on the same real capture.
 *
 * Both fixtures are verbatim responses from the live 0.18.4 NVR (see
 * `tests/fixtures/frigate/README.md`): the recording segments of one 180 s window and the
 * `#EXTINF` list of the manifest nginx-vod builds for that window. The derivation below mirrors
 * `src/player/timeline.rs` (test-only; production derivation stays server-side), and the expected
 * offsets match `tests/player.rs` on the same numbers.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { manifestTime, wallTime, type TimelineClip } from './vod';

type Segment = { start_time: number; end_time: number; duration: number };

const fixtures = join(process.cwd(), 'tests', 'fixtures', 'frigate');

const segments: Segment[] = JSON.parse(readFileSync(join(fixtures, 'recordings-1796379480-1796379660.json'), 'utf8'));

const durations: number[] = readFileSync(join(fixtures, 'vod-range-1796379480-1796379660-index-v1.m3u8'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('#EXTINF:'))
    .map((line) => Math.round(Number.parseFloat(line.slice('#EXTINF:'.length)) * 1000));

/** Mirrors `timeline::clips`: the first playlist segment may swallow several whole files. */
function deriveClips(files: Segment[], playlist: number[]): TimelineClip[] {
    const leftover = files.length - playlist.length;

    if (playlist.length === 0 || leftover < 0) {
        return files.map((file) => ({
            start_time: file.start_time,
            end_time: file.start_time + file.duration,
            duration: Math.round(file.duration * 1000),
        }));
    }

    const merged = files.slice(1, 1 + leftover).map((file) => Math.round(file.duration * 1000));
    const first = Math.max(0, playlist[0] - merged.reduce((total, duration) => total + duration, 0));

    return [
        {
            start_time: files[0].end_time - first / 1000,
            end_time: files[0].end_time,
            duration: first,
        },
        ...files.slice(1, 1 + leftover).map((file, index) => ({
            start_time: file.start_time,
            end_time: file.start_time + merged[index] / 1000,
            duration: merged[index],
        })),
        ...files.slice(1 + leftover).map((file, index) => ({
            start_time: file.start_time,
            end_time: file.start_time + playlist[index + 1] / 1000,
            duration: playlist[index + 1],
        })),
    ];
}

const clips = deriveClips(segments, durations);

describe('deriveClips', () => {
    it('reproduces the manifest durations from the real capture', () => {
        expect(segments).toHaveLength(19);
        expect(durations).toHaveLength(18);
        expect(clips).toHaveLength(19);

        // The first playlist segment is the partial first file plus the second file.
        expect(clips[0].duration + clips[1].duration).toBe(durations[0]);
        expect(durations[0]).toBe(11_987);
        expect(clips[0].duration).toBe(1_665);

        // Every later segment is exactly one file.
        durations.slice(1).forEach((duration, index) => {
            expect(clips[index + 2].duration).toBe(duration);
        });

        expect(clips.reduce((total, clip) => total + clip.duration, 0)).toBe(181_139);
        expect(durations.reduce((total, duration) => total + duration, 0)).toBe(181_139);
    });
});

describe('manifestTime', () => {
    it('matches the Rust implementation on the real timeline', () => {
        // `tests/player.rs::the_inverse_maps_back_on_the_real_timeline` asserts the same offset.
        expect(manifestTime(1_796_379_544.703305, clips)).toBeCloseTo(66_067.305, 1);

        // The event starts inside the file at 1_796_379_540, 4.703 s in.
        expect(manifestTime(1_796_379_480, clips)).toBeCloseTo(542.667, 0);
        expect(manifestTime(1_796_379_540, clips)).toBeCloseTo(60_840, 0);
    });

    it('clamps before and after the manifest', () => {
        expect(manifestTime(1, clips)).toBe(0);
        expect(manifestTime(1_796_400_000, clips)).toBe(181_139);
        expect(manifestTime(Number.NaN, clips)).toBe(0);
    });

    it('skips a clip with duration 0 instead of seeking before the playlist', () => {
        const timeline: TimelineClip[] = [
            { start_time: 100, end_time: 110, duration: 10_000 },
            { start_time: 110, end_time: 120, duration: 0 },
            { start_time: 120, end_time: 130, duration: 9_500 },
        ];

        expect(manifestTime(115, timeline)).toBe(10_000);
        expect(manifestTime(126, timeline)).toBe(15_500);
    });
});

describe('wallTime', () => {
    it('inverts manifestTime on the real timeline, including a clip boundary', () => {
        const samples = [
            1_796_379_480,
            1_796_379_481.5,
            1_796_379_491.322,
            1_796_379_500,
            1_796_379_559,
            1_796_379_650,
            1_796_379_659.9,
        ];

        for (const t of samples) {
            expect(wallTime(manifestTime(t, clips), clips)).toBeCloseTo(t, 6);
        }

        const boundary = clips[1].end_time;
        expect(boundary).toBe(1_796_379_491.322);
        expect(wallTime(manifestTime(boundary, clips), clips)).toBeCloseTo(boundary, 6);
    });

    it('snaps a time in a recording gap to the next clip', () => {
        const timeline: TimelineClip[] = [
            { start_time: 100, end_time: 110, duration: 10_000 },
            { start_time: 140, end_time: 150, duration: 10_000 },
        ];

        expect(manifestTime(125, timeline)).toBe(10_000);
        expect(wallTime(manifestTime(125, timeline), timeline)).toBe(140);
        expect(wallTime(manifestTime(145, timeline), timeline)).toBeCloseTo(145, 6);
    });

    it('returns the end of the last playable clip or 0', () => {
        expect(wallTime(1_000_000, clips)).toBeCloseTo(clips[clips.length - 1].end_time, 6);
        expect(wallTime(0, [])).toBe(0);
        expect(wallTime(Number.POSITIVE_INFINITY, clips)).toBe(0);
    });
});
