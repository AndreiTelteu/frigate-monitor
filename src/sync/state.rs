//! Sync health: what the worker last did for each server, and when it will try again.
//!
//! `/api/health` and the UI banner read exactly this, so nothing here is secret: a server name,
//! counts, durations, the error message and timestamps. Response bodies, URLs with credentials
//! and event payloads never reach it.
//!
//! The state lives in the process that runs the worker. There is one, because leadership keeps a
//! single writer per server; a second instance reports its own (empty or skipped) view rather
//! than guessing at the leader's.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde::Serialize;

/// First retry after a failed cycle, doubled on every further failure.
pub const BASE_BACKOFF_SECONDS: i64 = 15;

/// Ceiling for the backoff, so a long outage still retries every quarter of an hour.
pub const MAX_BACKOFF_SECONDS: i64 = 15 * 60;

/// Seconds to wait before the cycle after `failures` consecutive failures.
///
/// Doubles from [`BASE_BACKOFF_SECONDS`] and saturates at [`MAX_BACKOFF_SECONDS`]. No jitter:
/// the advisory lock already serializes writers, so instances cannot pile up on Frigate.
pub fn backoff_seconds(failures: u32) -> i64 {
    let doublings = failures.saturating_sub(1).min(16);
    (BASE_BACKOFF_SECONDS << doublings).min(MAX_BACKOFF_SECONDS)
}

/// One server's last cycle, in epoch seconds.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSync {
    pub server_id: u64,
    pub server: String,
    /// `true` after a clean cycle; `false` while backing off or after a partial one.
    pub ok: bool,
    pub last_attempt_at: Option<i64>,
    pub last_success_at: Option<i64>,
    pub consecutive_failures: u32,
    /// Epoch seconds before which the worker will not call Frigate again.
    pub next_attempt_at: Option<i64>,
    pub last_error: Option<String>,
    /// Rows written by the last cycle.
    pub last_rows: u64,
    pub last_duration_ms: u64,
    /// Cameras that failed in the last cycle without failing the whole cycle.
    pub degraded_cameras: Vec<String>,
}

impl ServerSync {
    fn note(&mut self, server_id: u64, server: &str, now: i64) {
        self.server_id = server_id;
        self.server = server.to_owned();
        self.last_attempt_at = Some(now);
    }
}

/// The outcome of one cycle, as the worker records it.
#[derive(Debug, Clone)]
pub struct Report<'a> {
    pub server_id: u64,
    pub server: &'a str,
    pub now: i64,
    pub rows: u64,
    pub duration_ms: u64,
    pub degraded_cameras: Vec<String>,
    /// Set when the cycle failed as a whole.
    pub error: Option<String>,
}

/// The shared, in-process sync state.
///
/// `Clone` shares the map, so the worker and the health handler see the same entries. Tests
/// build their own instead of touching [`shared`].
#[derive(Debug, Clone, Default)]
pub struct Health {
    entries: Arc<Mutex<BTreeMap<u64, ServerSync>>>,
}

impl Health {
    pub fn new() -> Self {
        Self::default()
    }

    /// The process-wide state the server, the worker and `/api/health` share.
    pub fn shared() -> &'static Self {
        static SHARED: OnceLock<Health> = OnceLock::new();

        SHARED.get_or_init(Self::new)
    }

    /// Record the outcome of one cycle.
    pub fn record(&self, report: &Report<'_>) {
        let servers = {
            let mut entries = self.lock();
            let entry = entries.entry(report.server_id).or_default();

            entry.note(report.server_id, report.server, report.now);
            entry.last_rows = report.rows;
            entry.last_duration_ms = report.duration_ms;
            entry.degraded_cameras = report.degraded_cameras.clone();

            match &report.error {
                None => {
                    entry.ok = true;
                    entry.last_success_at = Some(report.now);
                    entry.consecutive_failures = 0;
                    entry.next_attempt_at = None;
                    entry.last_error = None;
                }
                Some(error) => {
                    entry.ok = false;
                    entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
                    entry.next_attempt_at = Some(report.now + backoff_seconds(entry.consecutive_failures));
                    entry.last_error = Some(error.clone());
                }
            }

            entries.values().cloned().collect::<Vec<_>>()
        };

        // Outside the lock: `publish` must not run while the map is held, or a slow subscriber
        // would block `/api/health` behind it.
        crate::sync::stream::publish_sync_status(&servers);
    }

    /// Epoch seconds before which the next cycle should not call Frigate.
    pub fn next_attempt_at(&self, server_id: u64) -> Option<i64> {
        self.lock().get(&server_id).and_then(|entry| entry.next_attempt_at)
    }

    pub fn for_server(&self, server_id: u64) -> Option<ServerSync> {
        self.lock().get(&server_id).cloned()
    }

    pub fn snapshot(&self) -> Vec<ServerSync> {
        self.lock().values().cloned().collect()
    }

    /// Forget a server, so a rebuild starts from a clean slate.
    pub fn forget(&self, server_id: u64) {
        self.lock().remove(&server_id);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<u64, ServerSync>> {
        // A panic while the map is locked leaves at worst a stale snapshot; poisoning the whole
        // health endpoint over it would hide the real problem.
        self.entries.lock().unwrap_or_else(|error| error.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_then_saturates() {
        assert_eq!(backoff_seconds(1), 15);
        assert_eq!(backoff_seconds(2), 30);
        assert_eq!(backoff_seconds(3), 60);
        assert_eq!(backoff_seconds(4), 120);
        assert_eq!(backoff_seconds(20), MAX_BACKOFF_SECONDS);
    }

    #[test]
    fn a_failure_schedules_the_next_attempt_and_a_success_clears_it() {
        let health = Health::new();

        health.record(&Report {
            server_id: 7,
            server: "home",
            now: 1_000,
            rows: 0,
            duration_ms: 12,
            degraded_cameras: Vec::new(),
            error: Some("frigate request timed out".to_owned()),
        });

        let entry = health.for_server(7).expect("recorded");

        assert!(!entry.ok);
        assert_eq!(entry.consecutive_failures, 1);
        assert_eq!(entry.next_attempt_at, Some(1_015));

        health.record(&Report {
            server_id: 7,
            server: "home",
            now: 1_030,
            rows: 3,
            duration_ms: 8,
            degraded_cameras: vec!["garage".to_owned()],
            error: None,
        });

        let entry = health.for_server(7).expect("recorded");

        assert!(entry.ok);
        assert_eq!(entry.consecutive_failures, 0);
        assert_eq!(entry.next_attempt_at, None);
        assert_eq!(entry.last_success_at, Some(1_030));
        assert_eq!(entry.last_rows, 3);
        assert_eq!(entry.degraded_cameras, vec!["garage".to_owned()]);
    }
}
