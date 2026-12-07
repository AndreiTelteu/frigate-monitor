//! `GET /events` and `GET /events/{event}`: the review grid and one event's detail page.
//!
//! The grid and `GET /api/events` read the same [`Filters`] parsed by
//! [`crate::http::handlers::event_feed::parse_filters`], and both go through
//! [`crate::models::event::feed_state`] / [`crate::models::event::feed`]. The Inertia props are
//! therefore the first page of exactly the feed the client keeps paging in JSON; Frigate is never
//! called here, so an unreachable NVR only affects thumbnails and the sync banner.
//!
//! The detail page reads the local row for everything it shows as metadata, so a cold deep link
//! paints without waiting for the NVR. Only the playback body needs Frigate: when that call fails
//! the page still renders, with the reason where the player would be.

use std::collections::BTreeMap;

use laravel::db::{self, col};
use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use serde::Serialize;

use crate::frigate;
use crate::http::handlers::event_feed::{EventItem, parse_filters};
use crate::http::handlers::saved_views;
use crate::models::event::{self, Event, Filters};
use crate::models::{Camera, EventNote, Tag, User, tag};
use crate::player::{self, EventRef, Range, playlist, ranges, timeline};
use crate::sync::state::{self, ServerSync};

/// How far around the event the review ranges are computed. The same window
/// `GET /api/events/{id}/playback` uses, so both answer with the same ranges and markers.
const REVIEW_WINDOW_SECONDS: f64 = 3.0 * 3600.0;

pub async fn index(Authenticated(user): Authenticated<User>, request: Request) -> laravel::Result<Page> {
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
    let saved_views = saved_views::for_user(user.id).await?;
    let csrf_token = request.session().map(|session| session.token()).unwrap_or_default();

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
            savedViews => saved_views,
            csrfToken => csrf_token,
        },
    ))
}

/// One event's detail page.
///
/// The local row is the source of truth for the header and the metadata panel, so a cold deep
/// link never waits for the NVR. The playback body is the same one the JSON endpoint returns;
/// when it cannot be built the page still renders and says why.
///
/// The page also owns the write side of its notes and tags panels, so it receives the CSRF token
/// and the server's full tag catalogue: the client only ever composes requests to this app, never
/// to Frigate.
pub async fn show(
    Authenticated(user): Authenticated<User>,
    Params(id): Params<String>,
    request: Request,
) -> laravel::Result<Page> {
    let Some(event) = Event::query().filter(Event::id.eq(&id)).first().await? else {
        return Err(laravel::abort(404));
    };

    let neighbors = Neighbors {
        prev: neighbour(&event, Direction::Older).await?,
        next: neighbour(&event, Direction::Newer).await?,
    };
    let notes = notes(&event.id, Some(user.id)).await?;
    let tags = tags(&event.id).await?;
    let available_tags = tag::catalogue(event.server_id)
        .await?
        .into_iter()
        .map(TagItem::from)
        .collect();
    let csrf_token = request.session().map(|session| session.token()).unwrap_or_default();
    let (playback, playback_error) = match review_payload(&event).await {
        Ok(playback) => (Some(playback), None),
        Err(reason) => (None, Some(reason)),
    };

    Ok(inertia::render(
        "Events/Show",
        ShowPage {
            event: EventItem::from(event),
            snapshot_url: playlist::event_snapshot_url(&id).unwrap_or_default(),
            playback,
            playback_error,
            neighbors,
            notes,
            tags,
            available_tags,
            csrf_token,
        },
    ))
}

/// Which side of an event the reviewer is stepping to.
#[derive(Clone, Copy)]
enum Direction {
    Older,
    Newer,
}

/// The nearest event of the same camera in one direction, ordered like the timeline markers.
///
/// Deliberately unbounded: the header's Prev/Next are page links into the camera's history, while
/// the player's own Prev/Next seek inside the loaded review window. Ties on `start_time` are not
/// meaningful — Frigate ids embed the start time, so two events of a camera cannot share one.
async fn neighbour(event: &Event, direction: Direction) -> laravel::Result<Option<event::Marker>> {
    let query = db::table("events")
        .select((col("id"), col("start_time"), col("end_time"), col("label")))
        .filter(col("server_id").eq(event.server_id))
        .filter(col("camera").eq(event.camera.as_str()));

    let query = match direction {
        Direction::Older => query
            .filter(col("start_time").lt(event.start_time))
            .order_by(col("start_time").desc()),
        Direction::Newer => query
            .filter(col("start_time").gt(event.start_time))
            .order_by(col("start_time").asc()),
    };

    query.first::<event::Marker>().await
}

/// The notes of one event, oldest first. `viewer` marks the current user's own notes so the page
/// can offer a delete button only where it would be accepted; the export reads the same list with
/// no viewer and therefore no ownership flag.
pub(crate) async fn notes(event_id: &str, viewer: Option<u64>) -> laravel::Result<Vec<NoteItem>> {
    let notes: Vec<EventNote> = EventNote::query()
        .filter(EventNote::event_id.eq(event_id))
        .order_by(col("created_at").asc())
        .get()
        .await?;

    Ok(notes
        .into_iter()
        .map(|note| match viewer {
            Some(viewer_id) => NoteItem::for_viewer(note, viewer_id),
            None => NoteItem::from(note),
        })
        .collect())
}

pub(crate) async fn tags(event_id: &str) -> laravel::Result<Vec<TagItem>> {
    #[derive(db::FromRow)]
    struct PivotRow {
        tag_id: u64,
    }

    let rows: Vec<PivotRow> = db::table("event_tags")
        .select(("tag_id",))
        .filter(col("event_id").eq(event_id))
        .get()
        .await?;

    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let ids: Vec<u64> = rows.into_iter().map(|row| row.tag_id).collect();
    let tags: Vec<Tag> = Tag::query()
        .filter(Tag::id.is_in(&ids))
        .order_by(col("name").asc())
        .get()
        .await?;

    Ok(tags.into_iter().map(TagItem::from).collect())
}

/// The body `GET /api/events/{id}/playback` serves, built here as well because the page paints the
/// player from its first response instead of waiting for a second request.
///
/// This mirrors [`crate::http::handlers::api::playback`]; the two must answer identically, or the
/// first paint and every later client fetch would disagree about ranges and markers.
async fn review_payload(event: &Event) -> Result<ReviewPayload, String> {
    let Some(end) = event.end_time else {
        return Err("The event is still in progress; playback is available when it ends.".to_owned());
    };

    let client = frigate::shared().map_err(|error| error.to_string())?;
    let now = laravel::now().timestamp().as_second() as f64;
    let window_from = event.start_time - REVIEW_WINDOW_SECONDS;
    // A finished event always ends before `now`; `max(end)` only guards against a skewed clock.
    let window_to = (end + REVIEW_WINDOW_SECONDS).min(now).max(end);

    let markers = event::markers(&event.camera, window_from, window_to)
        .await
        .map_err(|error| error.to_string())?;

    let segments = match client.recordings(&event.camera, window_from, window_to).await {
        Ok(segments) => timeline::overlapping(segments, window_from, window_to),
        Err(frigate::Error::NotFound) => Vec::new(),
        Err(error) => return Err(error.to_string()),
    };
    // Spans only need clip boundaries; the playlist durations would cost a second request.
    let spans = timeline::spans(&timeline::clips(&segments, &[]));

    let occurrences: Vec<ranges::Occurrence> = markers
        .iter()
        .map(|marker| ranges::Occurrence {
            start_time: marker.start_time,
            end_time: marker.end_time,
        })
        .collect();
    let merged = ranges::merge(&occurrences, &spans, ranges::Options::at(now));
    let current_range_index = ranges::locate(&merged, event.start_time);

    let reference = EventRef {
        id: &event.id,
        camera: &event.camera,
        start: event.start_time,
        end,
    };

    // An event with no recording at all keeps the event-playlist fallback.
    let playback = match current_range_index {
        Some(index) => player::playback_range(client, reference, merged[index].start, merged[index].end).await,
        None => player::playback(client, reference).await,
    }
    .map_err(|error| error.to_string())?;

    Ok(ReviewPayload {
        playback,
        camera: event.camera.clone(),
        ranges: merged,
        current_range_index,
        markers,
    })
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

/// The detail page's props. `event` keeps the API's snake_case row shape, so the grid and the
/// detail page read one contract for one event.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShowPage {
    event: EventItem,
    /// The detected frame as a `/frigate/...` proxy path. Built here, not in the browser, and
    /// independent of the playback body so a live event still has a poster.
    snapshot_url: String,
    playback: Option<ReviewPayload>,
    /// Why the player has nothing to show. Present exactly when `playback` is absent.
    playback_error: Option<String>,
    neighbors: Neighbors,
    notes: Vec<NoteItem>,
    tags: Vec<TagItem>,
    /// Every tag of this event's server, whether attached or not, for the selector.
    available_tags: Vec<TagItem>,
    /// The web group's CSRF token, for the panels' JSON writes.
    csrf_token: String,
}

#[derive(Serialize)]
struct Neighbors {
    prev: Option<event::Marker>,
    next: Option<event::Marker>,
}

/// The playback body, identical to [`crate::http::handlers::api::playback`]'s response.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewPayload {
    #[serde(flatten)]
    playback: player::Playback,
    camera: String,
    ranges: Vec<Range>,
    current_range_index: Option<usize>,
    markers: Vec<event::Marker>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteItem {
    id: u64,
    body: String,
    /// Epoch seconds, like every other time the API sends.
    created_at: i64,
    /// Present only when the list was read for a viewer: true for a note that viewer wrote.
    #[serde(skip_serializing_if = "Option::is_none")]
    mine: Option<bool>,
}

impl NoteItem {
    /// The same row as [`From`], plus the ownership flag the detail page's panel needs.
    pub(crate) fn for_viewer(note: EventNote, viewer_id: u64) -> Self {
        Self {
            mine: Some(note.user_id == Some(viewer_id)),
            ..Self::from(note)
        }
    }
}

impl From<EventNote> for NoteItem {
    fn from(note: EventNote) -> Self {
        Self {
            id: note.id,
            body: note.body,
            created_at: note.created_at.as_second(),
            mine: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TagItem {
    id: u64,
    name: String,
    color: Option<String>,
}

impl From<Tag> for TagItem {
    fn from(tag: Tag) -> Self {
        Self {
            id: tag.id,
            name: tag.name,
            color: tag.color,
        }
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
