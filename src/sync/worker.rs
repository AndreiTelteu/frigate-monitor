//! The sync cycle and the loop that drives it.
//!
//! A cycle takes the advisory lock, refreshes what is due, syncs every enabled camera and records
//! the outcome. It never returns an error for a Frigate problem: those become
//! [`Outcome::Failed`] plus a backoff, because a long-running tick has nobody to send an error
//! to. Only "the database is unusable" escapes as `laravel::Error`.

use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use laravel::db::{self, FromRow, col, values};
use tracing::Instrument;

use crate::frigate::{self, ClientConfig, FrigateClient};
use crate::models::sync_cursor;
use crate::sync::{Error, Result, backfill, catalogue, incremental, leadership, state};
use crate::telemetry::{correlation, metrics};

/// How often a cycle runs, matching the 15 s incremental poll.
pub const CYCLE_INTERVAL_SECONDS: i64 = 15;

/// How often cameras, zones and labels are re-read from Frigate.
pub const CONFIG_INTERVAL_SECONDS: i64 = 60;

/// How often the last 24 h is re-read so edited events converge.
pub const RECONCILE_INTERVAL_SECONDS: i64 = 60 * 60;

/// The span reconciliation re-reads.
pub const RECONCILE_WINDOW_SECONDS: f64 = 86_400.0;

/// Retention of the one-shot backfill a camera gets the first time it is seen, in days.
pub const BOOTSTRAP_DAYS: f64 = 30.0;

/// One configured Frigate server.
#[derive(Debug, Clone, FromRow)]
pub struct Server {
    pub id: u64,
    pub name: String,
    pub base_url: String,
}

/// The servers the worker writes for, oldest first.
///
/// With no row in `frigate_servers`, the single server is adopted from `FRIGATE_URL`: until the
/// settings page that owns this table exists, the environment variable is the only configured
/// Frigate, and a worker that silently does nothing on a fresh install is worse than one that
/// picks up the URL the rest of the app already reads. Once a row exists it is the source of
/// truth and the variable is ignored.
///
/// Only the paths that write the cache adopt; `sync:status` and `sync:purge` read the configured
/// servers and never create one.
pub async fn sync_targets() -> laravel::Result<Vec<Server>> {
    let servers = active_servers().await?;

    if !servers.is_empty() {
        return Ok(servers);
    }

    let Some(url) = env_value("FRIGATE_URL") else {
        return Ok(servers);
    };

    adopt(&url).await?;

    active_servers().await
}

/// The active servers, oldest first, so logs and `/api/health` have a stable order.
pub async fn active_servers() -> laravel::Result<Vec<Server>> {
    db::table("frigate_servers")
        .filter(col("is_active").eq(true))
        .order_by(col("id").asc())
        .get()
        .await
}

async fn adopt(url: &str) -> laravel::Result<()> {
    let configured: Option<u64> = db::table("frigate_servers").value("id").await?;

    if configured.is_some() {
        return Ok(());
    }

    db::table("frigate_servers")
        .insert(values! {
            name: "Frigate",
            base_url: url,
        })
        .await?;

    tracing::info!(url, "adopted FRIGATE_URL as the sync server");

    Ok(())
}

/// Build the client for a server row.
///
/// `frigate_servers.password_enc` is not decrypted yet (PBI 004 owns the credential plumbing), so
/// a server that needs auth takes its token from `FRIGATE_TOKEN` / `FRIGATE_COOKIE` — the same
/// variables [`FrigateClient::from_env`] reads, and empty for the local NVR whose `auth.enabled`
/// is off.
pub fn client_for(server: &Server) -> std::result::Result<FrigateClient, frigate::Error> {
    let mut config = ClientConfig::new(server.base_url.clone());

    if let Some(token) = env_value("FRIGATE_TOKEN") {
        config = config.with_token(token)?;
    }

    if let Some(cookie) = env_value("FRIGATE_COOKIE") {
        config = config.with_cookie(cookie)?;
    }

    FrigateClient::new(config)
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

/// When each periodic job last ran, per server. It survives between ticks in the process that
/// runs the worker; a restart just refreshes config and reconciles once more.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Cadence {
    pub config_at: Option<i64>,
    pub reconcile_at: Option<i64>,
}

impl Cadence {
    fn config_due(&self, now: i64) -> bool {
        is_due(self.config_at, now, CONFIG_INTERVAL_SECONDS)
    }

    fn reconcile_due(&self, now: i64) -> bool {
        is_due(self.reconcile_at, now, RECONCILE_INTERVAL_SECONDS)
    }
}

fn is_due(last: Option<i64>, now: i64, interval: i64) -> bool {
    last.is_none_or(|last| now - last >= interval)
}

/// What a cycle did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Every due job ran and no camera failed.
    #[default]
    Synced,
    /// Some cameras failed; the rest synced.
    Partial,
    /// The cycle failed as a whole and the worker will back off.
    Failed,
    /// Another worker held the advisory lock, so this cycle wrote nothing.
    SkippedByLeader,
    /// Still inside the backoff window after an earlier failure; Frigate was not called.
    BackingOff,
}

impl Outcome {
    /// The label used in logs and `frigate_monitor_sync_cycles_total`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Synced => "synced",
            Self::Partial => "partial",
            Self::Failed => "failed",
            Self::SkippedByLeader => "skipped_by_leader",
            Self::BackingOff => "backing_off",
        }
    }
}

/// The result of one cycle, for the caller and for the logs.
#[derive(Debug, Default, Clone)]
pub struct CycleReport {
    pub outcome: Outcome,
    pub rows: u64,
    pub cameras: usize,
    /// Cameras that failed without failing the cycle.
    pub failed_cameras: Vec<(String, String)>,
    /// Cameras that were backfilled from scratch this cycle.
    pub bootstrapped: Vec<String>,
    pub config_refreshed: bool,
    pub reconciled: bool,
    pub duration_ms: u64,
}

/// What a cycle should do beyond its fixed cadence.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Options {
    /// Days of history the first backfill of a camera covers.
    pub bootstrap_days: f64,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            bootstrap_days: BOOTSTRAP_DAYS,
        }
    }
}

/// Run one cycle for `server` and record the outcome in `health`.
pub async fn cycle(
    server: &Server,
    client: &FrigateClient,
    cadence: &mut Cadence,
    options: &Options,
    health: &state::Health,
    now: i64,
) -> laravel::Result<CycleReport> {
    let started = Instant::now();

    if health.next_attempt_at(server.id).is_some_and(|next| now < next) {
        return Ok(CycleReport {
            outcome: Outcome::BackingOff,
            ..CycleReport::default()
        });
    }

    let Some(lock) = leadership::acquire(server.id).await? else {
        tracing::debug!(
            server_id = server.id,
            "another worker holds the sync lock; skipping this cycle"
        );

        return Ok(CycleReport {
            outcome: Outcome::SkippedByLeader,
            ..CycleReport::default()
        });
    };

    let (mut report, failure) = match drive(server, client, cadence, options, now).await {
        Ok(report) => (report, None),
        Err(error) => (CycleReport::default(), Some(error)),
    };

    report.duration_ms = started.elapsed().as_millis() as u64;

    match &failure {
        Some(error) => {
            report.outcome = Outcome::Failed;

            tracing::warn!(
                server_id = server.id,
                outcome = report.outcome.as_str(),
                rows = report.rows,
                duration_ms = report.duration_ms,
                error = %error,
                "sync cycle failed"
            );
        }
        None => {
            report.outcome = if report.failed_cameras.is_empty() {
                Outcome::Synced
            } else {
                Outcome::Partial
            };

            tracing::info!(
                server_id = server.id,
                outcome = report.outcome.as_str(),
                cameras = report.cameras,
                failed = report.failed_cameras.len(),
                rows = report.rows,
                duration_ms = report.duration_ms,
                "sync cycle finished"
            );
        }
    }

    health.record(&state::Report {
        server_id: server.id,
        server: &server.name,
        now,
        rows: report.rows,
        duration_ms: report.duration_ms,
        degraded_cameras: report.failed_cameras.iter().map(|(camera, _)| camera.clone()).collect(),
        error: failure.as_ref().map(ToString::to_string),
    });

    if let Err(error) = lock.release().await {
        // The lock session ends when the guard drops anyway, but unlocking first lets the next
        // cycle start without waiting for the connection to close.
        tracing::error!(server_id = server.id, error = %error, "could not release the sync lock");
    }

    Ok(report)
}

/// The work of one cycle, under the lock.
async fn drive(
    server: &Server,
    client: &FrigateClient,
    cadence: &mut Cadence,
    options: &Options,
    now: i64,
) -> Result<CycleReport> {
    let mut report = CycleReport::default();

    if cadence.config_due(now) {
        let cameras = catalogue::refresh(client, server.id).await?;

        cadence.config_at = Some(now);
        report.config_refreshed = true;

        tracing::debug!(server_id = server.id, cameras, "refreshed the camera catalogue");
    }

    let cameras = catalogue::enabled_cameras(server.id).await?;

    if cameras.is_empty() {
        return Err(Error::Data(
            "frigate reports no enabled cameras; nothing to sync".to_owned(),
        ));
    }

    let reconcile = cadence.reconcile_due(now);
    let mut failures: Vec<(String, Error)> = Vec::new();

    report.cameras = cameras.len();

    for camera in &cameras {
        let started = Instant::now();

        match sync_camera(server.id, client, camera, now, options, reconcile).await {
            Ok((rows, bootstrapped)) => {
                let duration_ms = started.elapsed().as_millis() as u64;

                report.rows += rows;

                if bootstrapped {
                    report.bootstrapped.push(camera.clone());
                }

                metrics::sync_rows(server.id, camera, rows);

                tracing::info!(
                    server_id = server.id,
                    camera,
                    rows,
                    bootstrapped,
                    duration_ms,
                    "camera sync finished"
                );
            }
            Err(error) => {
                let duration_ms = started.elapsed().as_millis() as u64;

                metrics::sync_failure(server.id, camera, error.kind());

                tracing::warn!(
                    server_id = server.id,
                    camera,
                    kind = error.kind(),
                    duration_ms,
                    error = %error,
                    "camera sync failed; carrying on with the other cameras"
                );

                failures.push((camera.clone(), error));
            }
        }
    }

    if reconcile {
        cadence.reconcile_at = Some(now);
        report.reconciled = true;
    }

    // Every camera failing means Frigate, not one camera. The transport errors decide whether the
    // whole cycle backs off; a contract error on every camera is reported but keeps the cadence.
    if failures.len() == cameras.len()
        && let Some((_, error)) = failures.iter().find(|(_, error)| error.is_unreachable())
    {
        return Err(error.clone());
    }

    report.failed_cameras = failures
        .into_iter()
        .map(|(camera, error)| (camera, error.to_string()))
        .collect();

    Ok(report)
}

/// One camera: bootstrap once, reconcile hourly, then poll incrementally.
async fn sync_camera(
    server_id: u64,
    client: &FrigateClient,
    camera: &str,
    now: i64,
    options: &Options,
    reconcile: bool,
) -> Result<(u64, bool)> {
    let cursor = sync_cursor::find(server_id, camera).await?;
    let bootstrapped = cursor.and_then(|cursor| cursor.last_full_sync_at).is_none();

    if bootstrapped {
        let after = now as f64 - options.bootstrap_days * 86_400.0;
        let report = backfill::run(server_id, client, camera, after, now as f64, backfill::WINDOW_SECONDS).await?;

        sync_cursor::mark_full_sync(server_id, camera).await?;

        if let Some(newest) = report.newest {
            sync_cursor::advance(server_id, camera, newest).await?;
        }

        // The backfill already covered the last 24 h, so reconciliation and the incremental poll
        // would only re-read rows that were just written.
        return Ok((report.written, true));
    }

    let mut rows = 0;

    if reconcile {
        let report = backfill::run(
            server_id,
            client,
            camera,
            now as f64 - RECONCILE_WINDOW_SECONDS,
            now as f64,
            backfill::WINDOW_SECONDS,
        )
        .await?;

        rows += report.written;
    }

    rows += incremental::run(server_id, client, camera, now).await?.written;

    Ok((rows, false))
}

/// One cycle for every active server. The tick and `sync:run` both call this.
pub async fn run_cycle() -> laravel::Result<()> {
    run_cycle_with(&Options::default()).await
}

/// One cycle for every active server, with explicit options (`sync:run --once --days`).
pub async fn run_cycle_with(options: &Options) -> laravel::Result<()> {
    let health = state::Health::shared();
    let now = now_seconds();

    for server in sync_targets().await? {
        let client = match client_for(&server) {
            Ok(client) => client,
            Err(error) => {
                tracing::error!(
                    server_id = server.id,
                    error = %error,
                    "sync could not build the Frigate client"
                );

                continue;
            }
        };

        let mut cadence = cadence_for(server.id);

        // A tick has no request to inherit an ID from, so it mints one: every line inside the
        // cycle (and the `X-Request-Id` the Frigate client sends) can be grepped by it.
        let id = correlation::generate();
        let cycle_id = id.as_ref().to_owned();
        let span = tracing::info_span!("sync", correlation_id = %cycle_id, server_id = server.id);

        let result = correlation::scoped(
            id,
            cycle(&server, &client, &mut cadence, options, health, now).instrument(span),
        )
        .await;

        match result {
            Ok(report) => metrics::sync_cycle(report.outcome.as_str()),
            Err(error) => {
                metrics::error("sync");
                tracing::error!(server_id = server.id, error = %error, "sync cycle could not run");
                continue;
            }
        }

        store_cadence(server.id, cadence);
    }

    Ok(())
}

/// The current time in epoch seconds, the unit every Frigate timestamp uses.
pub fn now_seconds() -> i64 {
    laravel::now().timestamp().as_second()
}

fn cadences() -> &'static Mutex<BTreeMap<u64, Cadence>> {
    static CADENCES: OnceLock<Mutex<BTreeMap<u64, Cadence>>> = OnceLock::new();

    CADENCES.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn cadence_for(server_id: u64) -> Cadence {
    cadences()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&server_id)
        .copied()
        .unwrap_or_default()
}

fn store_cadence(server_id: u64, cadence: Cadence) {
    cadences()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(server_id, cadence);
}
