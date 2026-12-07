//! `GET /metrics`: the process's counters in the Prometheus text exposition format.
//!
//! # Why the endpoint sits behind the login
//!
//! It is not public. Metrics answer "how many cameras, how busy, how slow" — operational detail
//! this app is not otherwise exposing to the internet, and the deployment has no separate metrics
//! token or internal listener to authenticate a scraper against. Reusing the session guard means
//! one credential policy instead of two, and an internal scrape (a signed-in session, or a curl
//! through the LAN) still works. The endpoint is off unless `METRICS_ENABLED=true`, so a default
//! deployment answers `404` and never appears in a scanner's output.
//!
//! # What is in the payload
//!
//! Counters and duration summaries are recorded by the app itself (requests, Frigate calls, sync
//! rows, cache lookups). The gauges are computed here, at scrape time, from state that only makes
//! sense as "right now":
//!
//! - `frigate_monitor_sse_subscribers` — open `GET /api/stream` connections in this process.
//! - `frigate_monitor_sync_lag_seconds` — time since a server's last successful cycle, from the
//!   worker's in-process state. It is absent before the first cycle of a process, which is honest:
//!   there is no lag to report until the worker has run once.
//! - `frigate_monitor_sync_last_duration_seconds` — the last cycle's wall time.
//!
//! No event id, camera image, cookie or upstream URL is in a label; see
//! [`crate::telemetry::metrics`] for the cardinality rules.

use laravel::config::Section;
use laravel::prelude::*;

use crate::config::services::Telemetry;
use crate::sync::{state, stream, worker};
use crate::telemetry::metrics::{self, Gauge};

pub async fn show(telemetry: Section<Telemetry>) -> laravel::Result<Response> {
    if !telemetry.metrics_enabled {
        return Err(laravel::abort(404));
    }

    let document = metrics::render(&gauges());

    Ok(Response::new(document)
        .with_header("content-type", "text/plain; version=0.0.4; charset=utf-8")
        .with_header("cache-control", "no-store"))
}

fn gauges() -> Vec<Gauge> {
    let now = worker::now_seconds();
    let mut gauges = vec![
        Gauge::scalar(
            "frigate_monitor_up",
            "1 while the application is serving requests.",
            1.0,
        ),
        Gauge::scalar(
            "frigate_monitor_sse_subscribers",
            "Open server-sent event streams in this process.",
            stream::subscriber_count() as f64,
        ),
    ];

    for server in state::Health::shared().snapshot() {
        let server_id = server.server_id.to_string();

        gauges.push(
            Gauge::scalar(
                "frigate_monitor_sync_last_duration_seconds",
                "Duration of the server's last sync cycle in seconds.",
                server.last_duration_ms as f64 / 1_000.0,
            )
            .with_label("server_id", server_id.clone()),
        );

        if let Some(success) = server.last_success_at {
            gauges.push(
                Gauge::scalar(
                    "frigate_monitor_sync_lag_seconds",
                    "Seconds since the server's last successful sync cycle.",
                    (now - success).max(0) as f64,
                )
                .with_label("server_id", server_id),
            );
        }
    }

    gauges
}
