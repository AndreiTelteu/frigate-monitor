//! Keeps the local read model converged with Frigate.
//!
//! # Cadence
//!
//! One cycle runs every 15 s and does up to three jobs with three different periods:
//!
//! | Job | Period | Purpose |
//! |---|---|---|
//! | `incremental` | 15 s | `after = last_seen - 60`, `sort=date_asc`, upsert by `id` |
//! | `refresh_config` | 60 s | cameras, zones and trackable labels into the local tables |
//! | `reconcile` | 1 h | re-reads the last 24 h so edited events (`end_time`, `sub_label`, …) converge |
//!
//! The first cycle after a camera shows up backfills the retention window once
//! ([`worker::BOOTSTRAP_DAYS`]) and records it in `sync_cursors.last_full_sync_at`, so a restart
//! never re-downloads history.
//!
//! # One writer
//!
//! [`leadership`] takes a PostgreSQL advisory lock around the whole cycle, keyed on a hash of the
//! server id and the database name. Redis is deliberately not in this path: leadership has to be
//! correct when Redis is down, and a lock that can be skipped is worth more than one that can
//! hang. A cycle that cannot take the lock returns [`worker::Outcome::SkippedByLeader`] and
//! writes nothing.
//!
//! # Isolating one camera
//!
//! Every camera is polled with its own `cameras=` filter, and its failure is recorded and
//! skipped instead of aborting the cycle. That per-camera query is what makes the boundary
//! between cameras meaningful: a single unfiltered page interleaves cameras, so an error in it
//! cannot be attributed to one camera and per-batch isolation would either drop good cameras'
//! rows or re-fetch them. A batch that fails to *write* aborts only that camera's remaining
//! batches — a failed transaction means the database is unhealthy, and the next cycle re-reads
//! the same window for free.
//!
//! When every camera fails with a transport error the failure belongs to Frigate, not to a
//! camera: the cycle reports a failure and the worker backs off. Otherwise the cycle is partial
//! and the healthy cameras keep syncing.
//!
//! # Backoff
//!
//! [`worker::cycle`] records the outcome in [`state::Health`]; a failed cycle pushes
//! `next_attempt_at` out by [`state::backoff_seconds`], and cycles before that instant return
//! [`worker::Outcome::BackingOff`] without touching Frigate. `/api/health` and the UI banner read
//! the same state.
//!
//! # Logging
//!
//! Log lines carry counts, durations and the error message — never a response body, a URL with
//! credentials, or an event payload.

pub mod backfill;
pub mod catalogue;
pub mod incremental;
pub mod leadership;
pub mod state;
pub mod store;
pub mod stream;
pub mod worker;

use crate::frigate;

pub use worker::{
    Cadence, CycleReport, Options, Outcome, Server, active_servers, client_for, cycle, run_cycle, run_cycle_with,
    sync_targets,
};

/// A sync failure. The Frigate variant stays typed so the worker can tell "Frigate is down"
/// (retry with backoff) from "this camera/endpoint answered wrong" (skip it).
#[derive(Debug, Clone, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Frigate(#[from] frigate::Error),

    #[error("{0}")]
    Database(String),

    /// Frigate answered, but not with something sync can work with.
    #[error("{0}")]
    Data(String),
}

impl From<laravel::Error> for Error {
    fn from(error: laravel::Error) -> Self {
        Self::Database(error.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// True when the failure means Frigate itself is unreachable or sick, so the whole cycle
    /// should back off rather than treat it as one camera's problem.
    pub fn is_unreachable(&self) -> bool {
        matches!(self, Self::Frigate(error) if error.is_transient())
    }

    /// A stable class for logs and metric labels, never the message.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Frigate(error) => error.kind(),
            Self::Database(_) => "database",
            Self::Data(_) => "data",
        }
    }
}
