//! Windowed backfill over Frigate's offset pagination.
//!
//! Frigate pages only by `offset`, so a long range is split into time windows and each window is
//! paged with `sort=date_asc&limit=100`. The sorts are stable because `date_asc` is ordered by
//! `start_time` (ties broken by `id` on the server), so paging a fixed window cannot repeat a row.
//!
//! # Window boundaries
//!
//! Frigate filters with `start_time > after` and `start_time < before` — both **strict**. Two
//! adjacent windows `(a, b)` and `(b, c)` would therefore drop an event whose `start_time` is
//! exactly `b`. Each window starts [`WINDOW_OVERLAP_SECONDS`] before its boundary instead, so the
//! boundary event is read by the later window and only by it: the earlier window excluded it
//! because `start_time < b` was false. The overlap is one millisecond, which is far below any
//! realistic event spacing, and the ids fetched twice are still deduped before the write.

use std::collections::HashSet;

use crate::frigate::{Event, EventQuery, EventSort, FrigateClient};
use crate::sync::store;
use crate::sync::{Error, Result};

/// Default window: 24 h, matching the recipe in `docs/frigate-api.md` §7.
pub const WINDOW_SECONDS: f64 = 86_400.0;

/// Frigate's documented useful page size; the response also carries `path_data`, so 100 is
/// already several hundred KB on a busy camera.
pub const PAGE_LIMIT: u32 = 100;

/// Hard stop for a single window. 500 pages is 50 000 events in 24 h; hitting it means the
/// window is not a window, and silently truncating would lose rows without saying so.
pub const MAX_PAGES: usize = 500;

/// How far a window starts before its boundary; see the module docs.
pub const WINDOW_OVERLAP_SECONDS: f64 = 0.001;

/// What one backfill did.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Report {
    pub pages: usize,
    pub fetched: usize,
    /// Rows Frigate returned more than once (the window overlap, or a row inserted mid-paging).
    pub repeated: usize,
    pub written: u64,
    /// Newest `start_time` seen, so the caller can seed the incremental cursor.
    pub newest: Option<f64>,
}

/// Fetch every event in `(after, before)` with offset pagination, in `date_asc` order.
pub async fn fetch(
    client: &FrigateClient,
    camera: &str,
    after: Option<f64>,
    before: Option<f64>,
) -> Result<(Vec<Event>, usize)> {
    let mut events = Vec::new();
    let mut pages = 0;
    let mut offset = 0u32;

    loop {
        let query = EventQuery {
            cameras: vec![camera.to_owned()],
            after,
            before,
            limit: Some(PAGE_LIMIT),
            offset: Some(offset),
            sort: Some(EventSort::DateAsc),
            ..EventQuery::default()
        };

        let page = client.events(&query).await?;
        let rows = page.len();
        pages += 1;

        events.extend(page);

        if rows < PAGE_LIMIT as usize {
            return Ok((events, pages));
        }

        offset += rows as u32;

        if pages >= MAX_PAGES {
            return Err(Error::Data(format!(
                "camera {camera} returned {MAX_PAGES} full pages for one window; refusing to page further"
            )));
        }
    }
}

/// Backfill the range starting at `after` up to `before` in windows of `window` seconds and
/// upsert every event.
pub async fn run(
    server_id: u64,
    client: &FrigateClient,
    camera: &str,
    after: f64,
    before: f64,
    window: f64,
) -> Result<Report> {
    if !(window.is_finite() && window > 0.0) {
        return Err(Error::Data(format!("backfill window must be positive, got {window}")));
    }

    let mut report = Report::default();
    let mut seen: HashSet<String> = HashSet::new();
    let mut start = after;

    while start < before {
        let end = (start + window).min(before);
        // Frigate's `after`/`before` are strict (`start_time > after && start_time < before`), so
        // a window that starts exactly at the previous window's end would miss an event sitting on
        // that boundary. Starting every window a millisecond early makes the boundary event belong
        // to the later window and only to it.
        let from = start - WINDOW_OVERLAP_SECONDS;

        let (events, pages) = fetch(client, camera, Some(from), Some(end)).await?;
        report.pages += pages;
        report.fetched += events.len();

        let mut unique = Vec::with_capacity(events.len());

        for event in events {
            report.newest = Some(
                report
                    .newest
                    .map_or(event.start_time, |newest| newest.max(event.start_time)),
            );

            if seen.insert(event.id.clone()) {
                unique.push(event);
            } else {
                report.repeated += 1;
            }
        }

        report.written += store::upsert(server_id, &unique).await?;

        start = end;
    }

    Ok(report)
}
