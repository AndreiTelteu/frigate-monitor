//! Framework-free Frigate 0.18 client: one pooled HTTP client, typed models, explicit
//! retries and an error taxonomy the rest of the app can branch on.
//!
//! Nothing here depends on `laravel::` types, so the module is unit-testable and reusable
//! from the sync worker. Handlers use [`shared`] until the container owns a singleton, and
//! every other module must go through this client instead of calling `reqwest` directly.
//!
//! # Version tolerance for coverage
//!
//! `GET /api/{camera}/recordings/coverage?timelines=true` is documented for 0.18 yet the
//! live 0.18.4 build answers 404 (and omits the route from `/api/openapi.json`).
//! [`FrigateClient::coverage`] therefore probes once and returns `Ok(None)` for an
//! unsupported build, recording the answer in [`FrigateClient::supports_coverage`].
//! `crate::player` derives the same timeline from `/{camera}/recordings` plus the HLS
//! playlist durations; this module only reports the capability and fetches the pieces.

mod client;
mod error;
mod models;

pub use client::{ClientConfig, EventImage, EventQuery, EventSort, FrigateClient, shared, vod_base_url, vod_url};
pub use error::Error;
pub use models::{
    CameraConfig, CameraObjects, Coverage, CoverageSpan, CoverageStream, Event, EventContext, EventData, EventList,
    FrigateConfig, Go2rtcProducer, Go2rtcStream, RecordingSegment, TimeRange, TimelineClip, Version, VodClip,
    VodMapping, VodSequence,
};
