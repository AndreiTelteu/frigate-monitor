//! Everything that makes a failure debuggable without leaking it.
//!
//! - [`correlation`] carries a request's ID into the outgoing Frigate calls it makes, so one log
//!   search shows the whole chain when the NVR is slow.
//! - [`metrics`] keeps process-wide counters and duration summaries and renders them in the
//!   Prometheus text format for `GET /metrics`.
//! - [`redaction`] is the one place that decides what may appear in a log field or a metric
//!   label: paths without query strings, and values that print as `<redacted>`.
//!
//! Nothing here depends on `laravel::` types, so the Frigate client (which must stay
//! framework-free) can instrument itself without pulling the HTTP stack in.

pub mod correlation;
pub mod metrics;
pub mod redaction;
