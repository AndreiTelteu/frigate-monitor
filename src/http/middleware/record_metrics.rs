//! Request timing and counting for `GET /metrics`.
//!
//! The label is a route pattern, never the concrete path: `/events/1796379544.703305-lsyqwz`
//! and every other event share `/events/{event}`, so the series count stays bounded by the
//! routes the app defines. The query string is ignored for the same reason (and because it may
//! carry a token). The correlation ID is installed for the handler so the Frigate client can
//! forward it upstream.

use std::time::Instant;

use laravel::http::{Next, Request, Response, middleware};

use crate::telemetry::{correlation, metrics, redaction};

#[middleware]
pub async fn record_metrics(request: Request, next: Next) -> Response {
    let started = Instant::now();
    let method = request.method().as_str().to_owned();
    let route = route_label(request.path());

    if route == "other" {
        // A path the app does not define is still client-controlled; `safe_path` drops any
        // query string before it can reach a log line, and the whitelist keeps it out of a label.
        tracing::debug!(
            path = %redaction::safe_path(request.path()),
            method,
            "request for an unknown route"
        );
    }

    let correlation = request.id().map(ToOwned::to_owned);

    let response = match correlation {
        Some(id) => correlation::scoped(id, next.run(request)).await,
        None => next.run(request).await,
    };

    let status = response.status().as_u16();
    metrics::http_request(&method, route, status, started.elapsed());

    if status >= 500 {
        metrics::error("http_5xx");
    }

    response
}

/// The stable label for a path: an exact route when there is one, a route pattern for the
/// parametrised pages, and `other` for anything unrecognised.
///
/// `other` is deliberate: a scanner probing random URLs must not grow the metric set.
pub fn route_label(path: &str) -> &'static str {
    const STATIC: [&str; 18] = [
        "/",
        "/about",
        "/login",
        "/logout",
        "/auth/refresh",
        "/events",
        "/timeline",
        "/live",
        "/settings",
        "/_design",
        "/api/version",
        "/api/events",
        "/api/live/cameras",
        "/api/timeline",
        "/api/health",
        "/api/stream",
        "/metrics",
        "/up",
    ];

    if let Some(route) = STATIC.iter().find(|route| **route == path) {
        return route;
    }

    if path.starts_with("/events/") {
        return "/events/{event}";
    }

    if path.starts_with("/api/events/") {
        return if path.ends_with("/playback") {
            "/api/events/{event}/playback"
        } else {
            "/api/events/{event}"
        };
    }

    if path.starts_with("/frigate/") {
        return "/frigate/*";
    }

    "other"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concrete_ids_never_become_labels() {
        assert_eq!(route_label("/events/1796379544.703305-lsyqwz"), "/events/{event}");
        assert_eq!(
            route_label("/api/events/1796379544.703305-lsyqwz/playback"),
            "/api/events/{event}/playback"
        );
        assert_eq!(route_label("/api/events"), "/api/events");
        assert_eq!(route_label("/nope/123"), "other");
        assert_eq!(route_label("/frigate/api/config"), "/frigate/*");
    }
}
