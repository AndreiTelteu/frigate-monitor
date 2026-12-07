use laravel::config::Section;

#[derive(Debug, Clone, Section)]
pub struct Sentry {
    #[env("SENTRY_DSN")]
    pub dsn: Option<String>,
}

/// The ops knobs: whether this process answers `GET /metrics`.
///
/// Read as a `Section<Telemetry>` argument, so the value comes from the same environment the rest
/// of the app is configured from (and a test can override it without touching the process).
#[derive(Debug, Clone, Section)]
pub struct Telemetry {
    /// Off unless explicitly enabled; a default deployment has no scrape endpoint.
    #[env("METRICS_ENABLED", default = false)]
    pub metrics_enabled: bool,
}
