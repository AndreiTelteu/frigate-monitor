//! Pure timeline construction: recording segments plus playlist durations become the clip list
//! whose seek math lives in [`crate::player::seek`].
//!
//! The documented coverage endpoint carries `timelines.auto`, already split per clip. This build
//! does not expose it, so the same list is reconstructed from `GET /api/{camera}/recordings`
//! (start/end per recording file) and the `#EXTINF` durations of the exact manifest the browser
//! will play. nginx-vod concatenates whole recording files, so every file is one clip and the
//! playlist duration of a clip is its media length; only the first clip is partial (it starts at
//! the keyframe at or before the requested `from`) and only the last may be cut at `to`.
//!
//! A playlist segment may swallow more than one file (the partial first clip plus a full one), so
//! the derivation aligns from the file list: `segments.len() - durations.len()` files belong to
//! the first segment. Their durations are taken from the recordings API (within a millisecond of
//! what nginx-vod serves) and subtracted from the first `#EXTINF`, which keeps
//! `Σ clip.duration == Σ #EXTINF` exactly.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::frigate::{RecordingSegment, TimelineClip};

/// `NGINX_VOD_MAX_CLIPS`: a manifest with more clips answers 500, so windows are split below it.
pub const MAX_CLIPS_PER_MANIFEST: usize = 1080;

/// The split target leaves room for a manifest whose clip count can still grow while it is built.
pub const SAFE_CLIPS_PER_MANIFEST: usize = 900;

/// A single manifest never covers more than two hours (≈ 720 ten-second clips).
pub const MAX_WINDOW_SECONDS: f64 = 7_200.0;

/// Overlaps at file boundaries are normal; a hole wider than this is a real recording gap.
pub const GAP_TOLERANCE_SECONDS: f64 = 2.0;

/// A continuous stretch of recordings and the streams available in it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub start_time: f64,
    pub end_time: f64,
    pub streams: Vec<String>,
}

/// A stretch of the requested window with no recordings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Gap {
    pub start_time: f64,
    pub end_time: f64,
}

/// Where a window's timeline came from. The response shape is identical either way, so the player
/// never branches on the Frigate version.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// `recordings/coverage` exists (0.19+).
    Coverage,
    /// Derived from `recordings` segments plus the HLS playlist durations (0.18.4).
    Segments,
    /// Derived from an event's own playlist (`/vod/event/{id}`).
    Playlist,
}

/// One HLS manifest plus the clip list that describes it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub start: f64,
    pub end: f64,
    pub hls_url: String,
    pub source: Source,
    pub stream: String,
    pub timelines: BTreeMap<String, Vec<TimelineClip>>,
}

/// The response body of `GET /api/timeline`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    pub camera: String,
    pub range: Range,
    pub source: Source,
    pub stream: String,
    pub codecs_compatible: bool,
    pub spans: Vec<Span>,
    pub timelines: BTreeMap<String, Vec<TimelineClip>>,
    pub windows: Vec<Window>,
    pub unavailable: Vec<Gap>,
}

/// An inclusive wall-clock window, in epoch seconds.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Range {
    pub start: f64,
    pub end: f64,
}

/// Segments that overlap `from..to`, in time order. Frigate returns one segment that starts after
/// `before` for the same window, so the filter is explicit.
pub fn overlapping(mut segments: Vec<RecordingSegment>, from: f64, to: f64) -> Vec<RecordingSegment> {
    segments.retain(|segment| segment.start_time < to && segment.end_time > from);
    segments.sort_by(|left, right| left.start_time.total_cmp(&right.start_time));
    segments
}

/// Splits a range into windows of at most [`MAX_WINDOW_SECONDS`].
pub fn windows(from: f64, to: f64) -> Vec<(f64, f64)> {
    let mut windows = Vec::new();
    let mut start = from;

    while start < to {
        let end = (start + MAX_WINDOW_SECONDS).min(to);
        windows.push((start, end));
        start = end;
    }

    windows
}

/// Splits segments into manifest-sized chunks. The manifest is requested only for each chunk, so
/// the 1080-clip limit is never hit by the server.
pub fn chunks(segments: &[RecordingSegment], max: usize) -> Vec<&[RecordingSegment]> {
    let max = max.max(1);

    segments.chunks(max).collect()
}

/// Builds the clip list for one manifest.
///
/// `durations` are the manifest's `#EXTINF` values in milliseconds. When they are missing or do not
/// line up with the segments, the recording segments alone are used and every clip carries its own
/// media length.
pub fn clips(segments: &[RecordingSegment], durations: &[f64]) -> Vec<TimelineClip> {
    if segments.is_empty() {
        return Vec::new();
    }

    let leftover = segments.len() as isize - durations.len() as isize;

    if durations.is_empty() || leftover < 0 {
        return clips_from_segments(segments);
    }

    let leftover = leftover as usize;
    let merged: Vec<f64> = segments
        .iter()
        .skip(1)
        .take(leftover)
        .map(|segment| milliseconds(segment.duration))
        .collect();
    let first = (durations[0] - merged.iter().sum::<f64>()).max(0.0);
    let end = segments[0].end_time;

    let mut clips = Vec::with_capacity(segments.len());
    clips.push(clip(end - first / 1000.0, end, first));

    for (segment, duration) in segments.iter().skip(1).take(leftover).zip(merged) {
        clips.push(clip(
            segment.start_time,
            segment.start_time + duration / 1000.0,
            duration,
        ));
    }

    for (segment, duration) in segments.iter().skip(1 + leftover).zip(durations.iter().skip(1)) {
        clips.push(clip(
            segment.start_time,
            segment.start_time + duration / 1000.0,
            *duration,
        ));
    }

    clips
}

/// The fallback clip list, when no playlist duration list is available.
pub fn clips_from_segments(segments: &[RecordingSegment]) -> Vec<TimelineClip> {
    segments
        .iter()
        .map(|segment| {
            let duration = milliseconds(segment.duration);
            clip(segment.start_time, segment.start_time + duration / 1000.0, duration)
        })
        .collect()
}

/// Clips for an event's own playlist. The media ends at the event's `end_time`, so the clip list is
/// anchored there and the first clip starts at the keyframe lead-in before `start_time`.
pub fn event_clips(start: f64, end: f64, durations: &[f64]) -> Vec<TimelineClip> {
    let total: f64 = durations.iter().sum();
    let lead_in = total - (end - start) * 1000.0;
    let mut cursor = start - lead_in / 1000.0;

    durations
        .iter()
        .map(|duration| {
            let clip = clip(cursor, cursor + duration / 1000.0, *duration);
            cursor += duration / 1000.0;
            clip
        })
        .collect()
}

/// Merges the clips into continuous spans, ignoring holes no wider than the tolerance.
pub fn spans(clips: &[TimelineClip]) -> Vec<Span> {
    let mut spans: Vec<Span> = Vec::new();

    for clip in clips.iter().filter(|clip| !clip.is_skipped()) {
        match spans.last_mut() {
            Some(span) if clip.start_time <= span.end_time + GAP_TOLERANCE_SECONDS => {
                span.end_time = span.end_time.max(clip.end_time);
            }
            _ => spans.push(Span {
                start_time: clip.start_time,
                end_time: clip.end_time,
                streams: vec!["main".to_owned()],
            }),
        }
    }

    spans
}

/// The complement of the recorded spans inside the requested window.
pub fn unavailable(clips: &[TimelineClip], from: f64, to: f64) -> Vec<Gap> {
    let mut gaps = Vec::new();
    let mut cursor = from;

    for span in spans(clips) {
        let start = span.start_time.max(from);
        let end = span.end_time.min(to);

        if start > cursor + GAP_TOLERANCE_SECONDS {
            gaps.push(Gap {
                start_time: cursor,
                end_time: start,
            });
        }

        cursor = cursor.max(end);
    }

    if to > cursor + GAP_TOLERANCE_SECONDS {
        gaps.push(Gap {
            start_time: cursor,
            end_time: to,
        });
    }

    gaps
}

/// Merges spans from several windows into one ordered list.
pub fn merge_spans(spans: impl IntoIterator<Item = Span>) -> Vec<Span> {
    let mut merged: Vec<Span> = Vec::new();

    for span in spans {
        match merged.last_mut() {
            Some(last) if span.start_time <= last.end_time + GAP_TOLERANCE_SECONDS => {
                last.end_time = last.end_time.max(span.end_time);
            }
            _ => merged.push(span),
        }
    }

    merged
}

fn clip(start_time: f64, end_time: f64, duration: f64) -> TimelineClip {
    TimelineClip {
        start_time,
        end_time,
        duration,
        extra: Default::default(),
    }
}

fn milliseconds(seconds: f64) -> f64 {
    (seconds * 1000.0).round()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment(start: f64, duration: f64) -> RecordingSegment {
        RecordingSegment {
            id: format!("{start}"),
            start_time: start,
            end_time: start + duration,
            duration,
            motion: 0.0,
            objects: 0.0,
            extra: Default::default(),
        }
    }

    #[test]
    fn windows_are_at_most_two_hours_and_cover_the_range() {
        assert_eq!(windows(0.0, 100.0), vec![(0.0, 100.0)]);
        assert_eq!(windows(0.0, 8_000.0), vec![(0.0, 7_200.0), (7_200.0, 8_000.0)]);
        assert_eq!(windows(5.0, 5.0), Vec::<(f64, f64)>::new());
    }

    #[test]
    fn chunks_stay_below_the_nginx_clip_limit() {
        let segments: Vec<_> = (0..2_000).map(|index| segment(index as f64 * 10.0, 10.0)).collect();
        let chunks = chunks(&segments, SAFE_CLIPS_PER_MANIFEST);

        assert_eq!(chunks.len(), 3);
        assert!(chunks.iter().all(|chunk| chunk.len() <= SAFE_CLIPS_PER_MANIFEST));
        assert_eq!(chunks.iter().map(|chunk| chunk.len()).sum::<usize>(), 2_000);
        const { assert!(MAX_CLIPS_PER_MANIFEST > SAFE_CLIPS_PER_MANIFEST) };
    }

    #[test]
    fn a_playlist_segment_that_swallows_two_files_keeps_the_totals() {
        let segments = vec![segment(1_000.0, 10.122333), segment(1_010.0, 10.322333)];
        let durations = vec![11_987.0];

        let clips = clips(&segments, &durations);

        assert_eq!(clips.len(), 2);
        assert_eq!(clips[0].duration, 1_665.0);
        assert_eq!(clips[1].duration, 10_322.0);
        assert!((clips[0].start_time - 1_008.457333).abs() < 0.002);
        assert_eq!(clips[0].end_time, 1_010.122333);
        assert_eq!(clips[0].duration + clips[1].duration, durations.iter().sum::<f64>());
    }

    #[test]
    fn one_file_per_playlist_segment_maps_one_to_one() {
        let segments = vec![segment(100.0, 9.5), segment(110.0, 10.0), segment(120.5, 8.0)];
        let durations = vec![9_500.0, 10_000.0, 8_000.0];

        let clips = clips(&segments, &durations);

        assert_eq!(clips.len(), 3);
        assert_eq!(
            clips.iter().map(|clip| clip.duration).collect::<Vec<_>>(),
            vec![9_500.0, 10_000.0, 8_000.0]
        );
        assert_eq!(clips[0].start_time, 100.0);
        assert_eq!(clips[2].end_time, 128.5);
    }

    #[test]
    fn without_playlist_durations_the_segments_still_give_a_timeline() {
        let segments = vec![segment(100.0, 9.5), segment(110.0, 10.0)];

        let clips = clips(&segments, &[]);

        assert_eq!(clips.len(), 2);
        assert_eq!(clips[0].duration, 9_500.0);
        assert_eq!(clips[1].end_time, 120.0);
    }

    #[test]
    fn gaps_and_spans_come_from_the_clip_boundaries() {
        let clips = vec![
            clip(100.0, 110.0, 10_000.0),
            clip(110.1, 120.0, 9_900.0),
            clip(150.0, 160.0, 10_000.0),
        ];

        assert_eq!(
            spans(&clips),
            vec![
                Span {
                    start_time: 100.0,
                    end_time: 120.0,
                    streams: vec!["main".to_owned()],
                },
                Span {
                    start_time: 150.0,
                    end_time: 160.0,
                    streams: vec!["main".to_owned()],
                },
            ]
        );
        assert_eq!(
            unavailable(&clips, 95.0, 165.0),
            vec![
                Gap {
                    start_time: 95.0,
                    end_time: 100.0,
                },
                Gap {
                    start_time: 120.0,
                    end_time: 150.0,
                },
                Gap {
                    start_time: 160.0,
                    end_time: 165.0,
                },
            ]
        );
    }

    #[test]
    fn an_event_playlist_is_anchored_at_the_event_end() {
        let clips = event_clips(1_544.703305, 1_558.964237, &[15_623.0]);

        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].duration, 15_623.0);
        assert!((clips[0].end_time - 1_558.964237).abs() < 1e-6);
        assert!((clips[0].start_time - 1_543.341237).abs() < 1e-6);
        assert!(clips[0].lead_in_ms().abs() < 1e-6);
        assert!((crate::player::seek::manifest_time(1_544.703305, &clips) - 1_362.068).abs() < 0.01);
    }

    #[test]
    fn overlapping_segments_are_sorted_and_trailing_ones_dropped() {
        let segments = vec![segment(1_010.0, 10.0), segment(1_000.0, 10.1), segment(1_100.0, 10.0)];

        let overlapping = overlapping(segments, 1_000.0, 1_050.0);

        assert_eq!(overlapping.len(), 2);
        assert_eq!(overlapping[0].start_time, 1_000.0);
        assert_eq!(overlapping[1].start_time, 1_010.0);
    }
}
