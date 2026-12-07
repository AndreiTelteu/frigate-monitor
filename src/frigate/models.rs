//! Serde models for the Frigate 0.18 routes the app uses.
//!
//! Every model that can grow new upstream keys carries `#[serde(flatten)] extra`, so a
//! Frigate upgrade never breaks deserialization or silently drops data we may later need.
//! Types are intentionally permissive about nullability: the list endpoint returns a
//! projection with many `null` columns while `/api/events/{id}` returns the full row.

use std::collections::BTreeMap;
use std::fmt;
use std::ops::Deref;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Fields Frigate adds later are kept here instead of failing the parse.
type Extra = Map<String, Value>;

// ---------------------------------------------------------------------------
// /api/version
// ---------------------------------------------------------------------------

/// `GET /api/version` returns `text/plain` (e.g. `0.18.4-e078001`), not JSON.
///
/// The transparent wrapper keeps the raw string intact — feature detection compares the
/// `major.minor` prefix, never the build suffix.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Version(String);

impl Version {
    pub fn new(raw: impl Into<String>) -> Self {
        Self(raw.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// `"0.18"` for `0.18.4-e078001`; `None` when the build string is not `major.minor...`.
    pub fn major_minor(&self) -> Option<String> {
        let mut parts = self.0.split('.');
        let major = parts.next()?.trim();
        let minor = parts.next()?.trim();

        if major.is_empty() || minor.is_empty() || !major.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }

        let minor: String = minor.chars().take_while(char::is_ascii_digit).collect();

        if minor.is_empty() {
            return None;
        }

        Some(format!("{major}.{minor}"))
    }

    /// The app targets 0.18 only; anything else shows the incompatibility banner.
    pub fn is_supported(&self) -> bool {
        self.major_minor().as_deref() == Some("0.18")
    }
}

impl fmt::Display for Version {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/// One event row, from either `/api/events` (projection) or `/api/events/{id}` (full row).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    pub camera: String,
    pub label: String,
    #[serde(default)]
    pub zones: Vec<String>,
    /// Epoch seconds, as float — never milliseconds.
    pub start_time: f64,
    /// `None` while the event is still in progress.
    #[serde(default)]
    pub end_time: Option<f64>,
    #[serde(default)]
    pub has_clip: bool,
    #[serde(default)]
    pub has_snapshot: bool,
    #[serde(default)]
    pub plus_id: Option<String>,
    #[serde(default)]
    pub retain_indefinitely: bool,
    #[serde(default)]
    pub sub_label: Option<String>,
    #[serde(default)]
    pub top_score: Option<f64>,
    #[serde(default)]
    pub false_positive: Option<bool>,
    #[serde(default, rename = "box")]
    pub bounding_box: Option<Vec<f64>>,
    #[serde(default)]
    pub data: Option<EventData>,
    #[serde(default)]
    pub thumbnail: Option<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}

impl Event {
    pub fn is_in_progress(&self) -> bool {
        self.end_time.is_none()
    }

    pub fn duration_seconds(&self) -> Option<f64> {
        self.end_time.map(|end| end - self.start_time)
    }
}

/// The `data` blob of an event: detection metadata that varies by Frigate feature flags.
///
/// Only keys the app reads are typed; everything else is preserved. `attributes` is left as
/// `Value` because 0.18 returns `[]` for classic detectors and an object for classifiers.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct EventData {
    #[serde(default)]
    pub score: Option<f64>,
    #[serde(default)]
    pub top_score: Option<f64>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub average_estimated_speed: Option<f64>,
    #[serde(default)]
    pub velocity_angle: Option<f64>,
    #[serde(default)]
    pub recognized_license_plate: Option<String>,
    #[serde(default, rename = "box")]
    pub bounding_box: Option<Vec<f64>>,
    #[serde(default)]
    pub region: Option<Vec<f64>>,
    #[serde(default)]
    pub attributes: Option<Value>,
    #[serde(default)]
    pub path_data: Option<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// The list endpoint returns a bare JSON array; this newtype keeps the model name from the
/// API contract without losing slice ergonomics.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct EventList(pub Vec<Event>);

impl EventList {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn iter(&self) -> std::slice::Iter<'_, Event> {
        self.0.iter()
    }
}

impl Deref for EventList {
    type Target = [Event];

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl From<Vec<Event>> for EventList {
    fn from(events: Vec<Event>) -> Self {
        Self(events)
    }
}

impl IntoIterator for EventList {
    type Item = Event;
    type IntoIter = std::vec::IntoIter<Event>;

    fn into_iter(self) -> Self::IntoIter {
        self.0.into_iter()
    }
}

impl<'a> IntoIterator for &'a EventList {
    type Item = &'a Event;
    type IntoIter = std::slice::Iter<'a, Event>;

    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}

/// An inclusive wall-clock window, in epoch seconds. `end` is `None` when the window
/// contains an event that has not finished yet.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TimeRange {
    pub start: f64,
    pub end: Option<f64>,
}

/// Prev/current/next around one event, composed client-side.
///
/// Frigate 0.18 has no `/events/{id}/context` route (checked against the live
/// `/api/openapi.json`), so [`crate::frigate::FrigateClient::event_context`] derives it from
/// the event plus two one-row neighbour queries on the same camera.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EventContext {
    pub event: Event,
    pub previous: Option<Event>,
    pub next: Option<Event>,
    pub merged_range: Option<TimeRange>,
}

// ---------------------------------------------------------------------------
// Recordings: coverage + VOD mapping
// ---------------------------------------------------------------------------

/// One continuous recording span and the stream types available inside it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CoverageSpan {
    pub start_time: f64,
    pub end_time: f64,
    #[serde(default)]
    pub streams: Vec<String>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// Codec/audio metadata per stream (`main`, `sub`, …).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct CoverageStream {
    #[serde(default)]
    pub video_codec: Option<String>,
    #[serde(default)]
    pub has_audio: Option<bool>,
    #[serde(default)]
    pub audio_codec: Option<String>,
    #[serde(default)]
    pub audio_rate: Option<u32>,
    #[serde(default)]
    pub bitrate: Option<u64>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// One cut of the real HLS manifest: `duration` is milliseconds and already includes the
/// keyframe lead-in. `duration == 0` means the clip is skipped and must be ignored when
/// mapping wall time to manifest time (PBI 014 owns that math).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineClip {
    pub start_time: f64,
    pub end_time: f64,
    /// Milliseconds, including keyframe lead-in.
    #[serde(default)]
    pub duration: f64,
    #[serde(flatten)]
    pub extra: Extra,
}

impl TimelineClip {
    pub fn is_skipped(&self) -> bool {
        self.duration <= 0.0
    }

    pub fn wall_duration_ms(&self) -> f64 {
        (self.end_time - self.start_time) * 1000.0
    }

    /// How much the playlist clip is longer than the wall window because of the keyframe
    /// lead-in. Negative only for skipped clips, which callers must filter out first.
    pub fn lead_in_ms(&self) -> f64 {
        self.duration - self.wall_duration_ms()
    }
}

/// One recording segment from `GET /api/{camera}/recordings?after=&before=`.
///
/// This is the reliable timeline source on 0.18.4: the documented coverage route is absent
/// (see the fixture README) and `/api/recordings/unavailable` answers 500. `duration` is the
/// segment's media length in seconds, not the playlist clip length.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordingSegment {
    pub id: String,
    pub start_time: f64,
    pub end_time: f64,
    #[serde(default)]
    pub duration: f64,
    #[serde(default)]
    pub motion: f64,
    #[serde(default)]
    pub objects: f64,
    #[serde(flatten)]
    pub extra: Extra,
}

/// `/api/{camera}/recordings/coverage?timelines=true` payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Coverage {
    #[serde(default)]
    pub spans: Vec<CoverageSpan>,
    #[serde(default)]
    pub streams: BTreeMap<String, CoverageStream>,
    #[serde(default)]
    pub timelines: BTreeMap<String, Vec<TimelineClip>>,
    /// `false` when the window mixes codecs, forcing a discontinuity manifest.
    #[serde(default)]
    pub codecs_compatible: Option<bool>,
    #[serde(flatten)]
    pub extra: Extra,
}

impl Coverage {
    /// The exact manifest realization; the preferred timeline when the window is uniform.
    pub fn auto(&self) -> &[TimelineClip] {
        self.timeline("auto").unwrap_or(&[])
    }

    pub fn timeline(&self, stream: &str) -> Option<&[TimelineClip]> {
        self.timelines.get(stream).map(Vec::as_slice)
    }
}

/// One nginx-vod source clip inside a sequence.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VodClip {
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub path: String,
    /// Milliseconds skipped from the start of the source file.
    #[serde(default, rename = "clipFrom")]
    pub clip_from: Option<f64>,
    #[serde(default, rename = "firstKeyFrameOffset")]
    pub first_key_frame_offset: Option<f64>,
    #[serde(default, rename = "keyFrameDurations")]
    pub key_frame_durations: Vec<f64>,
    #[serde(flatten)]
    pub extra: Extra,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct VodSequence {
    #[serde(default)]
    pub clips: Vec<VodClip>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// `GET /api/vod/{camera}/start/{s}/end/{e}` — the nginx-vod mapping, i.e. the exact
/// playlist timeline produced by the same `plan_clip` as `coverage.timelines.auto`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct VodMapping {
    #[serde(default)]
    pub cache: bool,
    #[serde(default)]
    pub discontinuity: bool,
    #[serde(default, rename = "consistentSequenceMediaInfo")]
    pub consistent_sequence_media_info: bool,
    /// Per-clip media duration in milliseconds, lead-in included.
    #[serde(default)]
    pub durations: Vec<f64>,
    #[serde(default)]
    pub segment_duration: Option<f64>,
    #[serde(default, rename = "initialClipIndex")]
    pub initial_clip_index: Option<usize>,
    #[serde(default)]
    pub sequences: Vec<VodSequence>,
    #[serde(flatten)]
    pub extra: Extra,
}

impl VodMapping {
    pub fn total_duration_ms(&self) -> f64 {
        self.durations.iter().sum()
    }
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct CameraObjects {
    #[serde(default)]
    pub track: Vec<String>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// The parts of a camera definition the app reads. The rest of the camera config is large
/// and version-dependent, so it stays in `extra`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct CameraConfig {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub zones: BTreeMap<String, Value>,
    #[serde(default)]
    pub objects: Option<CameraObjects>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// `/api/config`: cameras, zones and trackable labels. Frigate is big (tens of KB), so only
/// the stable, useful keys are typed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct FrigateConfig {
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub cameras: BTreeMap<String, CameraConfig>,
    #[serde(flatten)]
    pub extra: Extra,
}

impl FrigateConfig {
    pub fn camera_names(&self) -> impl Iterator<Item = &str> {
        self.cameras.keys().map(String::as_str)
    }
}

// ---------------------------------------------------------------------------
// Live: go2rtc
// ---------------------------------------------------------------------------

/// One go2rtc producer (input) as reported by `/api/go2rtc/streams`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Go2rtcProducer {
    #[serde(default)]
    pub id: Option<u64>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub format_name: Option<String>,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub remote_addr: Option<String>,
    #[serde(default)]
    pub user_agent: Option<String>,
    #[serde(default)]
    pub medias: Vec<String>,
    #[serde(flatten)]
    pub extra: Extra,
}

/// A go2rtc stream entry. The endpoint returns `{ "<name>": Go2rtcStream, … }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Go2rtcStream {
    #[serde(default)]
    pub producers: Vec<Go2rtcProducer>,
    /// Consumers are diagnostics only; keep them untyped rather than mirroring go2rtc's
    /// internal schema.
    #[serde(default)]
    pub consumers: Vec<Value>,
    #[serde(flatten)]
    pub extra: Extra,
}
