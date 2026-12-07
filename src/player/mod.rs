//! Player contract: the clip timeline that describes an HLS manifest, the seek math on top of it,
//! and the two API bodies that hand both to the browser.
//!
//! Frigate 0.18.4 documents `GET /api/{camera}/recordings/coverage?timelines=true` but does not
//! serve it (404, absent from `/api/openapi.json`), and its `/api/vod/...` JSON mapping answers
//! 400. The supported derivation is the recording segment list plus the `#EXTINF` durations of the
//! exact manifest the player will load, which reproduces the same clip boundaries nginx-vod
//! concatenates. When a build exposes coverage, [`source::timeline`] uses it instead; the response
//! shape and the seek math do not change.

pub mod playlist;
pub mod ranges;
pub mod seek;
pub mod source;
pub mod timeline;

pub use playlist::Stream;
pub use ranges::{locate as locate_range, merge as merge_ranges};
pub use seek::{manifest_time, wall_time};
pub use source::{EventRef, Playback, cache_key, playback, playback_range, timeline as fetch_timeline};
pub use timeline::{Gap, Range, Source, Span, Timeline, Window};
