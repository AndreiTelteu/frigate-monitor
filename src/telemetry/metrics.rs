//! Process-wide counters and duration summaries, rendered for Prometheus.
//!
//! There is no metrics backend to configure: the numbers are a handful of `f64`s in a `Mutex`,
//! which is cheap enough to record on every request and impossible to make the app depend on.
//! `GET /metrics` (`METRICS_ENABLED=true`) renders them in the Prometheus text exposition format.
//!
//! Cardinality is bounded by construction:
//!
//! - HTTP labels are the route pattern (`/events/{event}`), never the concrete URL, so an event
//!   id does not create a new series.
//! - Upstream labels are the endpoint class (`/api/events`), not the camera or the query string.
//! - Sync labels are the server id and the camera name — a household has a handful of cameras and
//!   the label is what makes "which camera is slow" answerable.
//! - No event id, event payload, cookie, header or credential is ever a label.
//!
//! Recording happens whether or not the endpoint is exposed; only the scrape is gated by the
//! caller (`METRICS_ENABLED`), so a deployment can enable metrics later without a restart and see
//! the counters since boot.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

/// One gauge drawn at scrape time, such as the sync lag or the open streams.
#[derive(Debug, Clone, PartialEq)]
pub struct Gauge {
    pub name: &'static str,
    pub help: &'static str,
    pub labels: Vec<(&'static str, String)>,
    pub value: f64,
}

impl Gauge {
    /// A gauge with no labels.
    pub fn scalar(name: &'static str, help: &'static str, value: f64) -> Self {
        Self {
            name,
            help,
            labels: Vec::new(),
            value,
        }
    }

    #[must_use]
    pub fn with_label(mut self, key: &'static str, value: impl Into<String>) -> Self {
        self.labels.push((key, value.into()));
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Counter,
    Summary,
}

#[derive(Debug, Clone, Copy, Default)]
struct Observation {
    sum: f64,
    count: u64,
}

#[derive(Debug)]
struct Family {
    name: &'static str,
    help: &'static str,
    kind: Kind,
    scalars: BTreeMap<String, f64>,
    observations: BTreeMap<String, Observation>,
}

/// The registry behind the public recording functions. `Default` gives an empty one, which is
/// what the tests use so they do not share state with the process-wide instance.
#[derive(Debug, Default)]
pub struct Registry {
    families: BTreeMap<&'static str, Family>,
}

impl Registry {
    fn family(&mut self, name: &'static str, help: &'static str, kind: Kind) -> &mut Family {
        self.families.entry(name).or_insert_with(|| Family {
            name,
            help,
            kind,
            scalars: BTreeMap::new(),
            observations: BTreeMap::new(),
        })
    }

    fn add(&mut self, name: &'static str, help: &'static str, labels: &[(&'static str, &str)], delta: f64) {
        let key = render_labels(labels);
        *self.family(name, help, Kind::Counter).scalars.entry(key).or_insert(0.0) += delta;
    }

    fn observe(&mut self, name: &'static str, help: &'static str, labels: &[(&'static str, &str)], seconds: f64) {
        let key = render_labels(labels);
        let observation = self
            .family(name, help, Kind::Summary)
            .observations
            .entry(key)
            .or_default();

        observation.sum += seconds;
        observation.count += 1;
    }

    /// The exposition document: every recorded family, then the gauges the caller computed.
    pub fn render(&self, gauges: &[Gauge]) -> String {
        let mut out = String::new();

        for family in self.families.values() {
            match family.kind {
                Kind::Counter => {
                    if family.scalars.is_empty() {
                        continue;
                    }

                    write_meta(&mut out, family.name, family.help, "counter");

                    for (labels, value) in &family.scalars {
                        out.push_str(&format!("{}{} {}\n", family.name, labels, format_value(*value)));
                    }
                }
                Kind::Summary => {
                    if family.observations.is_empty() {
                        continue;
                    }

                    write_meta(&mut out, family.name, family.help, "summary");

                    for (labels, observation) in &family.observations {
                        out.push_str(&format!(
                            "{}_sum{} {}\n",
                            family.name,
                            labels,
                            format_value(observation.sum)
                        ));
                        out.push_str(&format!("{}_count{} {}\n", family.name, labels, observation.count));
                    }
                }
            }
        }

        let mut drawn: BTreeMap<&'static str, (&'static str, Vec<String>)> = BTreeMap::new();

        for gauge in gauges {
            let labels = gauge
                .labels
                .iter()
                .map(|(key, value)| (*key, value.as_str()))
                .collect::<Vec<_>>();
            let line = format!(
                "{}{} {}\n",
                gauge.name,
                render_labels(&labels),
                format_value(gauge.value)
            );

            drawn
                .entry(gauge.name)
                .or_insert_with(|| (gauge.help, Vec::new()))
                .1
                .push(line);
        }

        for (name, (help, lines)) in drawn {
            write_meta(&mut out, name, help, "gauge");

            for line in lines {
                out.push_str(&line);
            }
        }

        out
    }
}

fn global() -> &'static Mutex<Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();

    REGISTRY.get_or_init(|| Mutex::new(Registry::default()))
}

fn registry() -> MutexGuard<'static, Registry> {
    // A panic while a counter is being updated loses one sample; poisoning every later scrape
    // would hide the outage that caused it.
    global().lock().unwrap_or_else(|error| error.into_inner())
}

/// The Prometheus exposition document for the process, including the gauges computed at scrape
/// time.
pub fn render(gauges: &[Gauge]) -> String {
    registry().render(gauges)
}

/// One completed HTTP request, counted and observed.
pub fn http_request(method: &str, route: &str, status: u16, elapsed: Duration) {
    let status = status.to_string();
    let labels = [("method", method), ("route", route), ("status", status.as_str())];

    let mut registry = registry();
    registry.add(
        "frigate_monitor_http_requests_total",
        "HTTP requests handled, by method, route pattern and status.",
        &labels,
        f64::from(1),
    );
    registry.observe(
        "frigate_monitor_http_request_duration_seconds",
        "HTTP request duration in seconds, by method and route pattern.",
        &[("method", method), ("route", route)],
        elapsed.as_secs_f64(),
    );
}

/// One logical Frigate call, after its retries, with the endpoint class and the outcome.
pub fn upstream_request(endpoint: &str, outcome: &str, elapsed: Duration) {
    let mut registry = registry();
    registry.add(
        "frigate_monitor_upstream_requests_total",
        "Frigate requests by endpoint class and outcome.",
        &[("endpoint", endpoint), ("outcome", outcome)],
        f64::from(1),
    );
    registry.observe(
        "frigate_monitor_upstream_request_duration_seconds",
        "Frigate request duration in seconds, by endpoint class.",
        &[("endpoint", endpoint)],
        elapsed.as_secs_f64(),
    );
}

/// Rows one camera's sync wrote.
pub fn sync_rows(server_id: u64, camera: &str, rows: u64) {
    let server_id = server_id.to_string();

    registry().add(
        "frigate_monitor_sync_rows_upserted_total",
        "Events upserted into the read model, by server and camera.",
        &[("server_id", &server_id), ("camera", camera)],
        rows as f64,
    );
}

/// One camera's sync failure, with the error class.
pub fn sync_failure(server_id: u64, camera: &str, kind: &str) {
    let server_id = server_id.to_string();

    registry().add(
        "frigate_monitor_sync_failures_total",
        "Camera sync failures, by server, camera and error class.",
        &[("server_id", &server_id), ("camera", camera), ("kind", kind)],
        f64::from(1),
    );
}

/// One finished sync cycle for a server.
pub fn sync_cycle(outcome: &str) {
    registry().add(
        "frigate_monitor_sync_cycles_total",
        "Sync cycles by outcome.",
        &[("outcome", outcome)],
        f64::from(1),
    );
}

/// One cache lookup: `hit`, `miss` or `error` (the store was unavailable or too slow).
pub fn cache_lookup(cache: &str, result: &str) {
    registry().add(
        "frigate_monitor_cache_requests_total",
        "Cache lookups by cache and result.",
        &[("cache", cache), ("result", result)],
        f64::from(1),
    );
}

/// A failure counted by class, so a dashboard can alert without parsing messages.
pub fn error(kind: &str) {
    registry().add(
        "frigate_monitor_errors_total",
        "Failures by class.",
        &[("kind", kind)],
        f64::from(1),
    );
}

/// The low-cardinality name of a Frigate path: camera names, ids and query strings collapse into
/// one endpoint class.
pub fn upstream_label(path: &str) -> &'static str {
    if path.starts_with("/api/version") {
        "/api/version"
    } else if path.starts_with("/api/events") {
        "/api/events"
    } else if path.starts_with("/api/config") {
        "/api/config"
    } else if path.starts_with("/api/go2rtc") {
        "/api/go2rtc"
    } else if path.starts_with("/api/vod") {
        "/api/vod"
    } else if path.starts_with("/vod/") {
        "/vod"
    } else if path.starts_with("/api/") && (path.ends_with("/recordings") || path.contains("/recordings/coverage")) {
        "/api/recordings"
    } else {
        "other"
    }
}

fn write_meta(out: &mut String, name: &str, help: &str, kind: &str) {
    out.push_str(&format!("# HELP {} {}\n", name, escape_value(help)));
    out.push_str(&format!("# TYPE {} {}\n", name, kind));
}

/// `{key="value",…}`, keys sorted so a family renders the same way every scrape.
fn render_labels(labels: &[(&'static str, &str)]) -> String {
    if labels.is_empty() {
        return String::new();
    }

    let mut labels = labels.to_vec();
    labels.sort_by_key(|(key, _)| *key);

    let pairs = labels
        .into_iter()
        .map(|(key, value)| format!("{key}=\"{}\"", escape_value(value)))
        .collect::<Vec<_>>();

    format!("{{{}}}", pairs.join(","))
}

fn escape_value(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n")
}

fn format_value(value: f64) -> String {
    if !value.is_finite() {
        return "0".to_owned();
    }

    if value.fract() == 0.0 && value.abs() < 9.0e15 {
        return (value as i64).to_string();
    }

    let mut text = format!("{value:.6}");

    while text.ends_with('0') {
        text.pop();
    }

    if text.ends_with('.') {
        text.pop();
    }

    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counters_and_summaries_render_the_exposition_format() {
        let mut registry = Registry::default();

        registry.add(
            "frigate_monitor_errors_total",
            "Failures by class.",
            &[("kind", "http_5xx")],
            2.0,
        );
        registry.observe(
            "frigate_monitor_http_request_duration_seconds",
            "HTTP request duration in seconds, by method and route pattern.",
            &[("method", "GET"), ("route", "/api/events")],
            0.125,
        );
        registry.observe(
            "frigate_monitor_http_request_duration_seconds",
            "HTTP request duration in seconds, by method and route pattern.",
            &[("method", "GET"), ("route", "/api/events")],
            0.375,
        );

        let document = registry.render(&[Gauge::scalar("frigate_monitor_up", "1 when the app is up.", 1.0)]);

        assert!(document.contains("# TYPE frigate_monitor_errors_total counter"));
        assert!(document.contains("frigate_monitor_errors_total{kind=\"http_5xx\"} 2"));
        assert!(document.contains("# TYPE frigate_monitor_http_request_duration_seconds summary"));
        assert!(
            document.contains(
                "frigate_monitor_http_request_duration_seconds_sum{method=\"GET\",route=\"/api/events\"} 0.5"
            )
        );
        assert!(
            document.contains(
                "frigate_monitor_http_request_duration_seconds_count{method=\"GET\",route=\"/api/events\"} 2"
            )
        );
        assert!(document.contains("# TYPE frigate_monitor_up gauge"));
        assert!(document.contains("frigate_monitor_up 1"));

        // Every non-comment line is `name{labels} value`, the shape a Prometheus scrape expects.
        for line in document.lines().filter(|line| !line.starts_with('#')) {
            let (_, value) = line.rsplit_once(' ').expect(line);
            assert!(value.parse::<f64>().is_ok(), "not a number in {line:?}");
        }
    }

    #[test]
    fn label_values_are_escaped() {
        assert_eq!(render_labels(&[("route", "a\"b\nc\\d")]), "{route=\"a\\\"b\\nc\\\\d\"}");
        assert_eq!(render_labels(&[]), "");
    }

    #[test]
    fn upstream_paths_collapse_to_bounded_labels() {
        assert_eq!(upstream_label("/api/events"), "/api/events");
        assert_eq!(upstream_label("/api/config"), "/api/config");
        assert_eq!(upstream_label("/api/version"), "/api/version");
        assert_eq!(upstream_label("/vod/curte/main/index.m3u8"), "/vod");
        assert_eq!(upstream_label("/api/curte/recordings"), "/api/recordings");
        assert_eq!(upstream_label("/api/curte/recordings/coverage"), "/api/recordings");
        assert_eq!(upstream_label("/api/vod/curte/start/1/end/2"), "/api/vod");
        assert_eq!(upstream_label("/somewhere-else"), "other");
    }

    #[test]
    fn fractional_values_never_use_scientific_notation() {
        assert_eq!(format_value(0.0), "0");
        assert_eq!(format_value(3.0), "3");
        assert_eq!(format_value(0.125), "0.125");
        assert_eq!(format_value(1.0 / 3.0), "0.333333");
        assert!(!format_value(1e-9).contains('e'));
    }

    #[test]
    fn an_empty_registry_renders_only_the_gauges_it_is_given() {
        let document = Registry::default().render(&[]);

        assert_eq!(document, "");
    }
}
