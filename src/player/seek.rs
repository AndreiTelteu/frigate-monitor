//! Wall clock ↔ HLS manifest time, with no I/O.
//!
//! Frigate's HLS VOD is a concatenation of recording clips. A clip's `duration` is its media
//! length in milliseconds and includes the keyframe lead-in, so the playlist offset of a wall
//! time `t` inside a clip is `Σ durations before + leadIn + (t - start_time) * 1000`. Clips
//! whose `duration` is `0` were skipped by `plan_clip`; they keep their real `start_time` and
//! `end_time`, so `leadIn` would be negative and any seek would land before the clip — they are
//! ignored entirely.
//!
//! Both directions use the same list, so `wall_time(manifest_time(t)) == t` for a `t` inside a
//! clip, and it snaps to the next available clip when `t` falls in a recording gap.

use crate::frigate::TimelineClip;

/// Offset in the HLS manifest, in milliseconds, for a wall time in epoch seconds.
///
/// Times before the first playable clip map to `0`, times after the last playable clip map to the
/// manifest's total duration, and a time in a gap maps to the end of the gap.
pub fn manifest_time(t: f64, clips: &[TimelineClip]) -> f64 {
    if !t.is_finite() {
        return 0.0;
    }

    let mut acc = 0.0;

    for clip in clips {
        if clip.is_skipped() {
            continue;
        }

        if t >= clip.end_time {
            acc += clip.duration;
            continue;
        }

        if t < clip.start_time {
            return acc;
        }

        return acc + clip.lead_in_ms() + (t - clip.start_time) * 1000.0;
    }

    acc
}

/// Wall time in epoch seconds for an offset in the HLS manifest, in milliseconds.
///
/// Offsets past the last playable clip return its `end_time`; an empty timeline returns `0.0`.
pub fn wall_time(ms: f64, clips: &[TimelineClip]) -> f64 {
    if !ms.is_finite() {
        return 0.0;
    }

    let mut acc = 0.0;

    for clip in clips {
        if clip.is_skipped() {
            continue;
        }

        if ms >= acc + clip.duration {
            acc += clip.duration;
            continue;
        }

        return clip.start_time + (ms - acc - clip.lead_in_ms()) / 1000.0;
    }

    clips
        .iter()
        .rev()
        .find(|clip| !clip.is_skipped())
        .map_or(0.0, |clip| clip.end_time)
}

#[cfg(test)]
mod tests {
    use serde_json::Map;

    use super::*;

    fn clip(start: f64, end: f64, duration: f64) -> TimelineClip {
        TimelineClip {
            start_time: start,
            end_time: end,
            duration,
            extra: Map::new(),
        }
    }

    /// A timeline with a keyframe lead-in on the first clip, a skipped clip and a 40 s gap.
    fn timeline() -> Vec<TimelineClip> {
        vec![
            clip(100.0, 110.0, 10_500.0),
            clip(110.0, 120.0, 10_000.0),
            clip(120.0, 130.0, 0.0),
            clip(160.0, 170.0, 10_000.0),
        ]
    }

    #[test]
    fn skips_zero_duration_clips_without_moving_the_accumulator() {
        let clips = timeline();

        assert_eq!(manifest_time(119.0, &clips), 19_500.0);
        assert_eq!(manifest_time(130.0, &clips), 20_500.0);
    }

    #[test]
    fn maps_wall_time_inside_a_clip_with_the_lead_in() {
        let clips = timeline();

        assert_eq!(manifest_time(100.0, &clips), 500.0);
        assert_eq!(manifest_time(105.0, &clips), 5_500.0);
        assert_eq!(manifest_time(160.0, &clips), 20_500.0);
        assert_eq!(manifest_time(165.0, &clips), 25_500.0);
    }

    #[test]
    fn times_before_and_after_the_timeline_are_clamped() {
        let clips = timeline();

        assert_eq!(manifest_time(50.0, &clips), 0.0);
        assert_eq!(manifest_time(1_000.0, &clips), 30_500.0);
        assert_eq!(manifest_time(f64::NAN, &clips), 0.0);
    }

    #[test]
    fn a_time_in_a_gap_maps_to_the_end_of_the_previous_clip() {
        let clips = timeline();

        assert_eq!(manifest_time(140.0, &clips), 20_500.0);
        assert_eq!(manifest_time(159.999, &clips), 20_500.0);
    }

    #[test]
    fn the_inverse_maps_back_inside_the_same_clip() {
        let clips = timeline();

        for t in [100.0, 100.5, 105.0, 109.999, 110.0, 115.0, 119.999, 160.0, 165.0, 169.9] {
            let back = wall_time(manifest_time(t, &clips), &clips);
            assert!((back - t).abs() < 1e-6, "t={t} came back as {back}");
        }
    }

    #[test]
    fn the_inverse_snaps_a_gap_to_the_next_clip() {
        let clips = timeline();

        assert!((wall_time(manifest_time(140.0, &clips), &clips) - 160.0).abs() < 1e-6);
        assert!((wall_time(0.0, &clips) - 99.5).abs() < 1e-6);
        assert_eq!(wall_time(30_500.0, &clips), 170.0);
        assert_eq!(wall_time(f64::INFINITY, &clips), 0.0);
    }

    #[test]
    fn an_empty_timeline_is_zero_not_a_panic() {
        assert_eq!(manifest_time(100.0, &[]), 0.0);
        assert_eq!(wall_time(1.0, &[]), 0.0);
        assert_eq!(manifest_time(100.0, &[clip(10.0, 20.0, 0.0)]), 0.0);
        assert_eq!(wall_time(1.0, &[clip(10.0, 20.0, 0.0)]), 0.0);
    }
}
