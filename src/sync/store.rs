//! Writes events into the read model: 500–1000 rows per statement, one transaction per batch.
//!
//! [`crate::models::event::upsert`] is already idempotent (`ON CONFLICT (id) DO UPDATE`), so a
//! window re-read after a crash converges instead of duplicating. The transaction is per batch,
//! not per cycle: a cycle can span thousands of rows, and losing all of them because the last
//! batch failed would mean re-downloading the whole window on the next attempt.

use std::collections::HashMap;

use laravel::db;

use crate::frigate::Event;
use crate::models::event;
use crate::sync::{Result, stream};

/// Rows per `INSERT ... ON CONFLICT` statement and per transaction.
pub const BATCH_ROWS: usize = 1_000;

/// Upsert `events` for `server_id`, returning the number of rows written.
pub async fn upsert(server_id: u64, events: &[Event]) -> Result<u64> {
    let mut written = 0;

    for batch in events.chunks(BATCH_ROWS) {
        written += db::transaction(async |_| event::upsert(server_id, batch).await).await?;

        // Announced after the commit: a rolled-back batch must never reach a browser.
        stream::publish_events(batch);
    }

    Ok(written)
}

/// Collect events keeping the last copy of each id.
///
/// Frigate's offset pagination can repeat a row when an event is inserted while a window is being
/// paged, and PostgreSQL rejects a single `ON CONFLICT DO UPDATE` statement that touches the same
/// row twice (`cannot affect row a second time`), so duplicates are removed before the write.
pub fn dedupe(events: Vec<Event>) -> Vec<Event> {
    let mut positions = HashMap::with_capacity(events.len());
    let mut unique = Vec::with_capacity(events.len());

    for event in events {
        match positions.get(&event.id) {
            Some(index) => unique[*index] = event,
            None => {
                positions.insert(event.id.clone(), unique.len());
                unique.push(event);
            }
        }
    }

    unique
}

/// Delete every cached event and cursor of one server, returning the number of events deleted.
///
/// The notes attached to those events go with them (`event_notes.event_id` cascades); Frigate
/// cannot restore a note, so callers must ask before purging a cache that has any.
pub async fn purge(server_id: u64) -> Result<u64> {
    let deleted = db::table("events")
        .filter(db::col("server_id").eq(server_id))
        .delete()
        .await?;

    db::table("sync_cursors")
        .filter(db::col("server_id").eq(server_id))
        .delete()
        .await?;

    Ok(deleted)
}
