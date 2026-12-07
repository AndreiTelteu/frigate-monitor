//! `GET /events`: the review grid's first page, rendered from the local read model.
//!
//! The page and `GET /api/events` read the same [`Filters`] parsed by
//! [`crate::http::handlers::event_feed::parse_filters`], and both go through
//! [`crate::models::event::feed_state`] / [`crate::models::event::feed`]. The Inertia props are
//! therefore the first page of exactly the feed the client keeps paging in JSON; Frigate is never
//! called here, so an unreachable NVR only affects thumbnails and the sync banner.

use std::collections::BTreeMap;

use laravel::db::{self, col};
use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use serde::Serialize;

use crate::http::handlers::event_feed::{EventItem, parse_filters};
use crate::models::Camera;
use crate::models::event::{self, Filters};
use crate::player::playlist;
use crate::sync::state::{self, ServerSync};

pub async fn index(request: Request) -> laravel::Result<Page> {
    let (filters, filter_error) = match parse_filters(request.uri().query().unwrap_or_default()) {
        Ok(filters) => (filters, None),
        Err(details) => (Filters::default(), Some(ignored(details))),
    };

    let feed_state = event::feed_state(&filters).await?;
    let feed = event::feed(&filters, feed_state.server_id).await?;

    let (labels, cameras) = match feed_state.server_id {
        Some(server_id) => (labels(server_id).await?, cameras(server_id).await?),
        None => (Vec::new(), Vec::new()),
    };

    let filters = PageFilters::from(&filters);
    let first_page = PageFeed {
        items: feed.items.into_iter().map(PageEvent::from).collect(),
        next_offset: feed.next_offset,
        total: feed_state.total,
    };
    let counts = Counts {
        total: feed_state.total,
        labels: labels.clone(),
    };
    let labels: Vec<String> = labels.into_iter().map(|entry| entry.label).collect();
    let server_status = server_status(feed_state.server_id);

    Ok(inertia::render(
        "Events/Index",
        props! {
            filters,
            cameras,
            labels,
            firstPage => first_page,
            counts,
            serverStatus => server_status,
            filterError => filter_error,
        },
    ))
}

/// One invalid parameter is enough to drop every filter, so say which ones were ignored instead
/// of silently rendering an unfiltered grid.
fn ignored(details: BTreeMap<String, Vec<String>>) -> String {
    let names: Vec<&str> = details.keys().map(String::as_str).collect();

    format!("Ignored invalid filter parameters: {}.", names.join(", "))
}

/// A camera the filter bar can offer: the local catalogue's enabled cameras first, plus any camera
/// that only appears in synced events (a camera removed from Frigate still has history worth
/// filtering).
async fn cameras(server_id: u64) -> laravel::Result<Vec<CameraOption>> {
    let mut known: Vec<CameraOption> = Camera::query()
        .filter(Camera::enabled.eq(true))
        .get()
        .await?
        .into_iter()
        .map(|camera| CameraOption {
            name: camera.name,
            friendly_name: camera.friendly_name,
        })
        .collect();

    known.sort_by(|a, b| a.name.cmp(&b.name));

    for camera in seen_cameras(server_id).await? {
        if !known.iter().any(|option| option.name == camera) {
            known.push(CameraOption {
                name: camera,
                friendly_name: None,
            });
        }
    }

    Ok(known)
}

#[derive(db::FromRow)]
struct CameraRow {
    camera: String,
}

async fn seen_cameras(server_id: u64) -> laravel::Result<Vec<String>> {
    let rows: Vec<CameraRow> = db::table("events")
        .select(("camera",))
        .filter(col("server_id").eq(server_id))
        .group_by(["camera"])
        .order_by(col("camera").asc())
        .get()
        .await?;

    Ok(rows.into_iter().map(|row| row.camera).collect())
}

/// The labels the local events actually carry, most frequent first. A dropdown built from Frigate's
/// configured labels would be noise: this database only knows what the sync has seen.
async fn labels(server_id: u64) -> laravel::Result<Vec<LabelCount>> {
    #[derive(db::FromRow)]
    struct LabelRow {
        label: String,
        count: i64,
    }

    let rows: Vec<LabelRow> = db::table("events")
        .select(("label", col("*").count().alias("count")))
        .filter(col("server_id").eq(server_id))
        .group_by(["label"])
        .order_by(col("label").asc())
        .get()
        .await?;

    let mut labels: Vec<LabelCount> = rows
        .into_iter()
        .map(|row| LabelCount {
            label: row.label,
            count: row.count,
        })
        .collect();

    labels.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.label.cmp(&b.label)));

    Ok(labels)
}

/// The sync worker runs in this process, so its last cycle is the honest reachability answer.
/// An empty snapshot means no cycle has reported here (another process runs the worker, or it has
/// not started yet), which is reported as `ok: null` rather than a made-up healthy status.
fn server_status(server_id: Option<u64>) -> ServerStatus {
    let servers = state::Health::shared().snapshot();
    let relevant: Vec<ServerSync> = match server_id {
        Some(server_id) => servers
            .into_iter()
            .filter(|entry| entry.server_id == server_id)
            .collect(),
        None => servers,
    };

    let ok = if relevant.is_empty() {
        None
    } else {
        Some(relevant.iter().all(|entry| entry.ok))
    };
    let last_sync_at = relevant.iter().filter_map(|entry| entry.last_success_at).max();

    ServerStatus {
        ok,
        last_sync_at,
        servers: relevant,
    }
}

#[derive(Serialize)]
struct PageFeed {
    items: Vec<PageEvent>,
    #[serde(rename = "nextOffset")]
    next_offset: Option<u64>,
    total: i64,
}

#[derive(Serialize)]
struct PageEvent {
    #[serde(flatten)]
    event: EventItem,
    #[serde(rename = "thumbnailUrl")]
    thumbnail_url: String,
}

impl From<event::Event> for PageEvent {
    fn from(event: event::Event) -> Self {
        let thumbnail_url = playlist::event_poster_url(&event.id).unwrap_or_default();

        Self {
            event: EventItem::from(event),
            thumbnail_url,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CameraOption {
    name: String,
    friendly_name: Option<String>,
}

#[derive(Clone, Serialize)]
struct LabelCount {
    label: String,
    count: i64,
}

#[derive(Serialize)]
struct Counts {
    /// Rows matching the current filters, the number the grid header shows.
    total: i64,
    /// Every label present on the active server, independent of the filters, so selecting one
    /// label does not remove the other options from the dropdown.
    labels: Vec<LabelCount>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerStatus {
    ok: Option<bool>,
    last_sync_at: Option<i64>,
    servers: Vec<ServerSync>,
}

/// The URL-shaped filters the client echoes back when it pages the JSON feed. Field names are
/// camelCase for the page; the query-string names stay the API's snake_case.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageFilters {
    cameras: Vec<String>,
    labels: Vec<String>,
    sub_labels: Vec<String>,
    zones: Vec<String>,
    after: Option<f64>,
    before: Option<f64>,
    min_score: Option<f64>,
    max_score: Option<f64>,
    min_length: Option<f64>,
    max_length: Option<f64>,
    has_clip: Option<bool>,
    in_progress: Option<bool>,
    q: Option<String>,
    recognized_license_plates: Vec<String>,
    sort: &'static str,
    limit: u64,
    offset: u64,
}

impl From<&Filters> for PageFilters {
    fn from(filters: &Filters) -> Self {
        Self {
            cameras: filters.cameras.clone(),
            labels: filters.labels.clone(),
            sub_labels: filters.sub_labels.clone(),
            zones: filters.zones.clone(),
            after: filters.after,
            before: filters.before,
            min_score: filters.min_score,
            max_score: filters.max_score,
            min_length: filters.min_length,
            max_length: filters.max_length,
            has_clip: filters.has_clip,
            in_progress: filters.in_progress,
            q: filters.q.clone(),
            recognized_license_plates: filters.recognized_license_plates.clone(),
            sort: filters.sort.as_str(),
            limit: filters.limit,
            offset: filters.offset,
        }
    }
}
