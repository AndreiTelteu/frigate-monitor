//! `GET /api/health`: the app's own view of itself and everything it depends on.
//!
//! Four answers, each one cheap enough to poll from the shell:
//!
//! - `frigate`: a real `GET /api/version`, so `latencyMs` is measured and `version` decides whether
//!   the build is one this app supports (`0.18.x`). No retries, short timeouts: a slow Frigate is
//!   reported as slow instead of holding the request open for the client's full 15 s budget.
//! - `go2rtc`: `GET /api/go2rtc/streams` on the same Frigate host, because live view depends on it.
//! - `redis`: one round trip, bounded to sub-second; a down Redis is a degradation, not a failure.
//! - `sync`: the worker's last cycle in this process, plus a read-only watermark from
//!   `sync_cursors` so a restart is not mistaken for a healthy, freshly synced cache.
//!
//! Nothing secret leaves here: no credentials, no internal URLs. A failed probe reports a stable
//! reason code (`unreachable`, `timeout`, `unauthorized`, …), never the wrapped transport error,
//! which would carry the upstream host.
//!
//! # Why the sync state is process-local plus a persisted watermark
//!
//! The worker records each cycle in an in-process map ([`crate::sync::state`]), so after a restart
//! that map is empty and `/api/health` cannot claim "healthy" — it reports `state: "starting"`.
//! A persisted *attempt* timestamp would be better, but the only persisted sync progress is
//! `sync_cursors` (per camera: how far events were read, and whether the one-shot backfill ran).
//! It answers "has this cache ever been synced?" and "how new is the newest event we read?", which
//! is exactly what a restart banner needs; inventing a per-cycle timestamp would need a schema
//! change this PBI does not own. The banner therefore says "the worker has not reported since this
//! process started" instead of either a false green or a false outage.

use std::time::{Duration, Instant};

use laravel::db;
use laravel::prelude::*;
use serde::Serialize;
use serde_json::json;

use crate::frigate::{self, ClientConfig, FrigateClient};
use crate::sync::state::{self, ServerSync};
use crate::sync::worker;

/// A healthy worker completes a cycle every 15 s; eight missed cycles mean it is stuck or gone.
pub const STALE_AFTER_SECONDS: i64 = 120;

/// Connect timeout for the probes: long enough for a LAN NVR, short enough to fail fast.
const CONNECT_TIMEOUT: Duration = Duration::from_millis(600);

/// Request timeout for the probes, below the Frigate client's production 15 s.
const REQUEST_TIMEOUT: Duration = Duration::from_millis(1_500);

/// `/api/version` must answer within this, or it is reported as a timeout.
const VERSION_BUDGET: Duration = Duration::from_millis(1_500);

/// go2rtc's catalogue returns more JSON than the version string; still bounded.
const GO2RTC_BUDGET: Duration = Duration::from_millis(1_200);

/// A Redis round trip is single-digit milliseconds locally; anything slower is already down.
const REDIS_BUDGET: Duration = Duration::from_millis(400);

/// The sync watermark is two aggregates over a per-camera table; a slow database is not health.
const CACHE_BUDGET: Duration = Duration::from_millis(500);

/// Why a dependency is not healthy, as a short stable code the UI can branch on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// No server row and no `FRIGATE_URL`: nothing is configured to talk to.
    NoServer,
    /// The configured base URL or credential is not something the client can use.
    InvalidConfig,
    /// The upstream did not answer at the transport level.
    Unreachable,
    /// The upstream answered too slowly for the probe's budget.
    Timeout,
    Unauthorized,
    Forbidden,
    /// The route is missing on this build (e.g. go2rtc disabled).
    NotFound,
    /// The upstream answered with an error status.
    Upstream,
    /// The upstream answered, but not with what the route promises.
    BadResponse,
}

impl Reason {
    fn of(error: &frigate::Error) -> Self {
        match error {
            frigate::Error::Unauthorized => Self::Unauthorized,
            frigate::Error::Forbidden => Self::Forbidden,
            frigate::Error::NotFound => Self::NotFound,
            frigate::Error::Upstream(_) => Self::Upstream,
            frigate::Error::Timeout => Self::Timeout,
            frigate::Error::Network(_) => Self::Unreachable,
            frigate::Error::Decode(_) => Self::BadResponse,
            frigate::Error::Invalid(_) => Self::InvalidConfig,
        }
    }
}

/// A dependency probe's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceHealth {
    pub ok: bool,
    pub reason: Option<Reason>,
}

impl ServiceHealth {
    fn up() -> Self {
        Self { ok: true, reason: None }
    }

    fn down(reason: Reason) -> Self {
        Self {
            ok: false,
            reason: Some(reason),
        }
    }
}

/// Frigate's answer, with the version this app keys its feature detection on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrigateHealth {
    pub ok: bool,
    pub version: Option<String>,
    /// `None` when Frigate could not be asked; only a known-wrong version disables features.
    pub compatible: Option<bool>,
    /// Time to the real `/api/version` answer (or to giving up), never invented.
    pub latency_ms: u64,
    pub reason: Option<Reason>,
}

impl FrigateHealth {
    fn down(latency_ms: u64, reason: Reason) -> Self {
        Self {
            ok: false,
            version: None,
            compatible: None,
            latency_ms,
            reason: Some(reason),
        }
    }
}

/// `ok`, `degraded`, `down` (a failing cycle), `starting` (worker has not reported since boot) or
/// `idle` (no server is configured, so there is nothing to sync).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncState {
    Idle,
    Starting,
    Ok,
    Degraded,
    Down,
}

/// What the cache holds, read from `sync_cursors` and never written by this endpoint.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cached {
    /// Cameras that have a sync cursor: the cache has been synced at least once.
    pub synced_cameras: u64,
    /// The newest event start time the cursors have read, in epoch seconds.
    pub newest_event_at: Option<f64>,
}

/// The worker's state, in the shape the shell banner reads.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHealth {
    pub state: SyncState,
    /// `null` means "no cycle has reported in this process", not "healthy".
    pub ok: Option<bool>,
    pub last_sync_at: Option<i64>,
    pub last_sync_age_seconds: Option<i64>,
    /// Healthy but silent for longer than [`STALE_AFTER_SECONDS`]: the worker stopped ticking.
    pub stale: bool,
    pub stale_after_seconds: i64,
    pub servers: Vec<ServerSync>,
    pub cached: Cached,
}

impl SyncHealth {
    /// Combine the in-process cycle reports with the persisted watermark.
    ///
    /// `configured` is how many active servers exist: no reports plus a configured server is
    /// "starting", while no reports and nothing configured is "idle". Pure, so the banner rules
    /// are tested without a worker.
    pub fn of(servers: &[ServerSync], configured: usize, cached: Cached, now: i64) -> Self {
        let last_sync_at = servers.iter().filter_map(|server| server.last_success_at).max();
        let last_sync_age_seconds = last_sync_at.map(|at| (now - at).max(0));

        let (state, ok) = if servers.is_empty() {
            if configured == 0 {
                (SyncState::Idle, None)
            } else {
                (SyncState::Starting, None)
            }
        } else if servers.iter().any(|server| !server.ok) {
            (SyncState::Down, Some(false))
        } else if servers.iter().any(|server| !server.degraded_cameras.is_empty()) {
            (SyncState::Degraded, Some(true))
        } else {
            (SyncState::Ok, Some(true))
        };

        let stale = matches!(state, SyncState::Ok | SyncState::Degraded)
            && last_sync_age_seconds.is_some_and(|age| age > STALE_AFTER_SECONDS);

        Self {
            state,
            ok,
            last_sync_at,
            last_sync_age_seconds,
            stale,
            stale_after_seconds: STALE_AFTER_SECONDS,
            servers: servers.to_vec(),
            cached,
        }
    }
}

/// What the client may still do. A known-wrong Frigate version disables exact seek and timelines;
/// an unknown version (`frigate.compatible == None`) keeps them on, because a failed probe is not
/// evidence that the build is wrong.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub exact_seek: bool,
    pub timeline: bool,
    pub live: bool,
}

impl Capabilities {
    fn of(frigate: &FrigateHealth, go2rtc: &ServiceHealth) -> Self {
        let version_supported = frigate.compatible != Some(false);

        Self {
            exact_seek: version_supported,
            timeline: version_supported,
            live: go2rtc.ok,
        }
    }
}

pub async fn show() -> Response {
    let config = laravel::config();
    let health = state::Health::shared();
    let now = worker::now_seconds();

    let servers = worker::active_servers().await.unwrap_or_default();
    let configured = servers.len();
    let client = probe_client(servers.first());

    // Concurrently, so the slowest probe sets the ceiling instead of the sum of all of them.
    let (frigate, go2rtc, redis, cached) = tokio::join!(
        probe_frigate(&client),
        probe_go2rtc(&client),
        probe_redis(),
        cached_data(),
    );

    let mut reported = health.snapshot();

    for server in &mut reported {
        server.last_error = server.last_error.as_deref().map(without_url);
    }

    let sync = SyncHealth::of(&reported, configured, cached, now);
    let capabilities = Capabilities::of(&frigate, &go2rtc);

    Json(json!({
        "app": {
            "ok": true,
            "name": config.app.name,
            "env": config.app.env.as_str(),
        },
        "frigate": frigate,
        "redis": redis,
        "go2rtc": go2rtc,
        "sync": sync,
        "capabilities": capabilities,
        "timestamp": now,
    }))
    .with_header("cache-control", "no-store")
}

/// A worker error as `/api/health` may report it: the reason, not the address it came from.
///
/// A `reqwest` transport error embeds the upstream URL, and this endpoint is deliberately
/// address-free. The part before the URL is the actionable one ("could not reach frigate"), so
/// that is kept and the rest is dropped.
fn without_url(message: &str) -> String {
    let cut = message.find("http://").or_else(|| message.find("https://"));
    let kept = match cut {
        Some(index) => message[..index].trim_end_matches([' ', '(', ',', ':']),
        None => return message.to_owned(),
    };

    if kept.is_empty() {
        return "frigate could not be reached".to_owned();
    }

    kept.to_owned()
}

/// A client for the first configured server, or `FRIGATE_URL` when no row exists yet.
///
/// The worker adopts `FRIGATE_URL` into a row on its first cycle; health never writes, so before
/// that first cycle the variable is read directly. Credentials come from the environment, the same
/// place the rest of the read path takes them until the server row's encrypted credentials are
/// wired in.
fn probe_client(server: Option<&worker::Server>) -> Result<FrigateClient, Reason> {
    let base_url = match server {
        Some(server) => server.base_url.clone(),
        None => env_value("FRIGATE_URL").ok_or(Reason::NoServer)?,
    };

    let mut config = ClientConfig::new(base_url)
        .with_timeouts(CONNECT_TIMEOUT, REQUEST_TIMEOUT)
        .with_retries(0, Duration::ZERO);

    if let Some(token) = env_value("FRIGATE_TOKEN") {
        config = config.with_token(token).map_err(|_| Reason::InvalidConfig)?;
    }

    if let Some(cookie) = env_value("FRIGATE_COOKIE") {
        config = config.with_cookie(cookie).map_err(|_| Reason::InvalidConfig)?;
    }

    FrigateClient::new(config).map_err(|_| Reason::InvalidConfig)
}

async fn probe_frigate(client: &Result<FrigateClient, Reason>) -> FrigateHealth {
    let client = match client {
        Ok(client) => client,
        Err(reason) => return FrigateHealth::down(0, *reason),
    };

    let started = Instant::now();
    let outcome = tokio::time::timeout(VERSION_BUDGET, client.version()).await;
    let latency_ms = started.elapsed().as_millis() as u64;

    match outcome {
        Ok(Ok(version)) => FrigateHealth {
            ok: true,
            compatible: Some(version.is_supported()),
            version: Some(version.to_string()),
            latency_ms,
            reason: None,
        },
        Ok(Err(error)) => FrigateHealth::down(latency_ms, Reason::of(&error)),
        Err(_) => FrigateHealth::down(latency_ms, Reason::Timeout),
    }
}

async fn probe_go2rtc(client: &Result<FrigateClient, Reason>) -> ServiceHealth {
    let client = match client {
        Ok(client) => client,
        Err(reason) => return ServiceHealth::down(*reason),
    };

    match tokio::time::timeout(GO2RTC_BUDGET, client.go2rtc_streams()).await {
        Ok(Ok(_)) => ServiceHealth::up(),
        Ok(Err(error)) => ServiceHealth::down(Reason::of(&error)),
        Err(_) => ServiceHealth::down(Reason::Timeout),
    }
}

async fn probe_redis() -> ServiceHealth {
    match tokio::time::timeout(REDIS_BUDGET, laravel::redis::get("frigate-monitor:health")).await {
        Ok(Ok(_)) => ServiceHealth::up(),
        Ok(Err(_)) => ServiceHealth::down(Reason::Unreachable),
        Err(_) => ServiceHealth::down(Reason::Timeout),
    }
}

/// The persisted side of the sync state: never fatal, never slow.
async fn cached_data() -> Cached {
    let result = tokio::time::timeout(CACHE_BUDGET, async {
        let synced_cameras = db::table("sync_cursors").count().await?;
        let newest_event_at: Option<f64> = db::table("sync_cursors").max("last_event_ts").await?;

        Ok::<Cached, laravel::Error>(Cached {
            synced_cameras,
            newest_event_at,
        })
    })
    .await;

    result.ok().and_then(Result::ok).unwrap_or_default()
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_known_wrong_version_disables_exact_seek_and_timeline() {
        let frigate = FrigateHealth {
            ok: true,
            version: Some("0.17.9".to_owned()),
            compatible: Some(false),
            latency_ms: 4,
            reason: None,
        };

        let capabilities = Capabilities::of(&frigate, &ServiceHealth::up());

        assert!(!capabilities.exact_seek);
        assert!(!capabilities.timeline);
        assert!(capabilities.live, "live does not depend on the version");
    }

    #[test]
    fn an_unknown_version_keeps_the_features_on() {
        let frigate = FrigateHealth::down(900, Reason::Timeout);

        let capabilities = Capabilities::of(&frigate, &ServiceHealth::down(Reason::Unreachable));

        assert!(capabilities.exact_seek, "a failed probe is not a version mismatch");
        assert!(capabilities.timeline);
        assert!(!capabilities.live, "go2rtc being down does disable live");
    }

    #[test]
    fn no_report_since_a_restart_is_starting_not_healthy() {
        let sync = SyncHealth::of(&[], 1, Cached::default(), 1_000);

        assert_eq!(sync.state, SyncState::Starting);
        assert_eq!(sync.ok, None);
        assert_eq!(sync.last_sync_at, None);
    }

    #[test]
    fn a_failing_cycle_is_down_and_a_clean_one_recovers() {
        let health = state::Health::new();

        health.record(&state::Report {
            server_id: 7,
            server: "home",
            now: 1_000,
            rows: 0,
            duration_ms: 20,
            degraded_cameras: Vec::new(),
            error: Some("frigate request timed out".to_owned()),
        });

        let down = SyncHealth::of(&health.snapshot(), 1, Cached::default(), 1_010);

        assert_eq!(down.state, SyncState::Down);
        assert_eq!(down.ok, Some(false));
        assert!(!down.stale);

        health.record(&state::Report {
            server_id: 7,
            server: "home",
            now: 1_020,
            rows: 3,
            duration_ms: 9,
            degraded_cameras: Vec::new(),
            error: None,
        });

        let up = SyncHealth::of(&health.snapshot(), 1, Cached::default(), 1_030);

        assert_eq!(up.state, SyncState::Ok);
        assert_eq!(up.ok, Some(true));
        assert_eq!(up.last_sync_at, Some(1_020));
        assert_eq!(up.last_sync_age_seconds, Some(10));
        assert!(!up.stale);
    }

    #[test]
    fn a_healthy_worker_that_stops_reporting_turns_stale() {
        let health = state::Health::new();

        health.record(&state::Report {
            server_id: 7,
            server: "home",
            now: 1_000,
            rows: 1,
            duration_ms: 5,
            degraded_cameras: Vec::new(),
            error: None,
        });

        let stale = SyncHealth::of(
            &health.snapshot(),
            1,
            Cached::default(),
            1_000 + STALE_AFTER_SECONDS + 1,
        );

        assert_eq!(stale.state, SyncState::Ok);
        assert!(stale.stale);

        let fresh = SyncHealth::of(&health.snapshot(), 1, Cached::default(), 1_030);
        assert!(!fresh.stale);
    }

    #[test]
    fn a_degraded_camera_is_not_a_failed_cycle() {
        let health = state::Health::new();

        health.record(&state::Report {
            server_id: 7,
            server: "home",
            now: 1_000,
            rows: 2,
            duration_ms: 11,
            degraded_cameras: vec!["garage".to_owned()],
            error: None,
        });

        let sync = SyncHealth::of(&health.snapshot(), 1, Cached::default(), 1_010);

        assert_eq!(sync.state, SyncState::Degraded);
        assert_eq!(sync.ok, Some(true));
    }

    #[test]
    fn nothing_configured_is_idle_rather_than_starting() {
        let sync = SyncHealth::of(&[], 0, Cached::default(), 1_000);

        assert_eq!(sync.state, SyncState::Idle);
        assert_eq!(sync.ok, None);
    }

    #[test]
    fn errors_map_to_stable_codes_without_transport_details() {
        assert_eq!(Reason::of(&frigate::Error::Timeout), Reason::Timeout);
        assert_eq!(
            Reason::of(&frigate::Error::Network("http://cogealac.nvr:5000 refused".to_owned())),
            Reason::Unreachable
        );
        assert_eq!(Reason::of(&frigate::Error::Upstream(503)), Reason::Upstream);
        assert_eq!(Reason::of(&frigate::Error::Unauthorized), Reason::Unauthorized);

        let rendered = serde_json::to_string(&ServiceHealth::down(Reason::Unreachable)).unwrap();
        assert_eq!(rendered, r#"{"ok":false,"reason":"unreachable"}"#);
        assert!(!rendered.contains("http://"));
    }

    #[test]
    fn worker_errors_keep_the_reason_and_drop_the_address() {
        assert_eq!(
            without_url("could not reach frigate: error sending request for url (http://cogealac.nvr:5000/api/events)"),
            "could not reach frigate: error sending request for url"
        );
        assert_eq!(without_url("frigate request timed out"), "frigate request timed out");
        assert_eq!(without_url("https://nvr.local refused"), "frigate could not be reached");
    }
}
