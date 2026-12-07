/**
 * Seek math for the HLS review player — the TypeScript mirror of `src/player/seek.rs`.
 *
 * `GET /api/timeline` and `GET /api/events/:id/playback` return `timelines.auto`, the clip list
 * that describes the exact manifest behind `hlsUrl`. A clip's `duration` is its media length in
 * milliseconds and includes the keyframe lead-in, so the playlist offset of a wall time `t` is
 * `Σ durations before + leadIn + (t - start_time) * 1000`.
 *
 * Clips with `duration <= 0` were skipped by nginx-vod's planner. They keep their real
 * `start_time`/`end_time`, so `leadIn` would be negative and a seek would land before the
 * beginning of the playlist; they are ignored entirely, exactly like the Rust implementation.
 */

export type TimelineClip = {
    start_time: number;
    end_time: number;
    /** Milliseconds, including the keyframe lead-in. */
    duration: number;
};

/** A clip is playable only when the planner gave it media. */
export function isPlayable(clip: TimelineClip): boolean {
    return clip.duration > 0;
}

/** The keyframe lead-in: how much longer the playlist clip is than its wall window. */
export function leadInMs(clip: TimelineClip): number {
    return clip.duration - (clip.end_time - clip.start_time) * 1000;
}

/**
 * Offset in the HLS manifest, in milliseconds, for a wall time in epoch seconds.
 *
 * Times before the first playable clip map to `0`, times after the last map to the manifest's total
 * duration, and a time in a recording gap maps to the end of the gap.
 */
export function manifestTime(t: number, clips: readonly TimelineClip[]): number {
    if (!Number.isFinite(t)) {
        return 0;
    }

    let acc = 0;

    for (const clip of clips) {
        if (!isPlayable(clip)) {
            continue;
        }

        if (t >= clip.end_time) {
            acc += clip.duration;
            continue;
        }

        if (t < clip.start_time) {
            return acc;
        }

        return acc + leadInMs(clip) + (t - clip.start_time) * 1000;
    }

    return acc;
}

/**
 * Wall time in epoch seconds for an offset in the HLS manifest, in milliseconds.
 *
 * Offsets past the last playable clip return its `end_time`; an empty timeline returns `0`.
 */
export function wallTime(ms: number, clips: readonly TimelineClip[]): number {
    if (!Number.isFinite(ms)) {
        return 0;
    }

    let acc = 0;

    for (const clip of clips) {
        if (!isPlayable(clip)) {
            continue;
        }

        if (ms >= acc + clip.duration) {
            acc += clip.duration;
            continue;
        }

        return clip.start_time + (ms - acc - leadInMs(clip)) / 1000;
    }

    for (let index = clips.length - 1; index >= 0; index -= 1) {
        const clip = clips[index];

        if (isPlayable(clip)) {
            return clip.end_time;
        }
    }

    return 0;
}
