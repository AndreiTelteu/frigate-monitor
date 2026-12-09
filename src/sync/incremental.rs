//! Incremental polling: `after = last_seen - 60`, plus every in-progress event, every cycle.
//!
//! The 60 s overlap is deliberate. The cursor stores the newest `start_time` that was *written*,
//! and Frigate's `after` is strictly `start_time > after`, so re-reading a minute back is how an
//! event that landed while the previous page was being written still gets picked up. The upsert
//! makes the re-read free of duplicates.
//!
//! In-progress events need their own query: `end_time` becomes set later, and by then the
//! incremental window has moved past their `start_time`. Re-reading them by id every cycle keeps
//! the "LIVE" badge and the duration honest, and the row is never deleted while it is open.
//!
//! On an idle camera the overlap keeps returning the newest event, so it is rewritten once per
//! cycle: one idempotent upsert, and the row's `updated_at` — which the events feed hashes into its
//! `ETag` — moves with it. That is the price of never missing a row that lands while a page is in
//! flight; the alternative, a conditional update that compares every column, buys back a single
//! write every 15 s and costs a raw statement the batch upsert cannot express.

use crate::frigate::{EventQuery, EventSort, FrigateClient};
use crate::models::{event, sync_cursor};
use crate::notifications;
use crate::sync::Result;
use crate::sync::backfill;
use crate::sync::store;

/// Re-read this much before the cursor; see the module docs.
pub const OVERLAP_SECONDS: f64 = 60.0;

/// Cap for the in-progress query. A household NVR has a handful open at once; 1000 is Frigate's
/// own ceiling for a single page.
pub const IN_PROGRESS_LIMIT: u32 = 1_000;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Report {
    /// Rows Frigate returned (before deduplication).
    pub fetched: usize,
    pub written: u64,
    /// New cursor position, when this pass saw any event.
    pub cursor: Option<f64>,
}

/// Read and write everything that changed on `camera` since the last cycle.
pub async fn run(server_id: u64, client: &FrigateClient, camera: &str, now: i64) -> Result<Report> {
    let cursor = sync_cursor::find(server_id, camera)
        .await?
        .and_then(|cursor| cursor.last_event_ts);

    let after = cursor.map_or(now as f64 - OVERLAP_SECONDS, |last| last - OVERLAP_SECONDS);

    let (mut events, _) = backfill::fetch(client, camera, Some(after), None).await?;

    let in_progress = client
        .events(&EventQuery {
            cameras: vec![camera.to_owned()],
            in_progress: Some(true),
            limit: Some(IN_PROGRESS_LIMIT),
            sort: Some(EventSort::DateAsc),
            ..EventQuery::default()
        })
        .await?;

    let fetched = events.len() + in_progress.len();
    events.extend(in_progress);

    let newest = events.iter().map(|event| event.start_time).reduce(f64::max).or(cursor);

    let events = store::dedupe(events);
    let ids: Vec<String> = events.iter().map(|event| event.id.clone()).collect();
    let known = event::existing_ids(&ids).await?;
    let written = store::upsert(server_id, &events).await?;

    // After the commit, like the stream: a rolled-back batch must never reach a phone.
    notifications::announce(
        server_id,
        events.into_iter().filter(|event| !known.contains(&event.id)).collect(),
    );

    // Only after the rows are committed: a failed write must not move the cursor past the data.
    if let Some(newest) = newest {
        sync_cursor::advance(server_id, camera, newest).await?;
    }

    Ok(Report {
        fetched,
        written,
        cursor: newest,
    })
}
