//! `GET /api/events/{id}/playback`: the one JSON the player needs for one event.
//!
//! Every media URL is built here, server-side, as the `/frigate/...` proxy path — the browser
//! never assembles a Frigate URL and never sees `/api/vod/.../master.m3u8`. The HLS range is
//! pinned to `main` when the build serves pinned ranges (0.18.4 does not) and falls back to the
//! unpinned range or the event's own playlist. `timelines` describes whichever manifest `hlsUrl`
//! points at, so `manifestTime` stays exact.
//!
//! The body also carries the review window: the merged ranges around the event
//! ([`crate::player::ranges`]), the index of the range the manifest covers, and the local event
//! markers. That lets the browser decide "same manifest, just seek" versus "load the next range"
//! without another round trip per event.

use laravel::prelude::*;
use serde::Serialize;
use serde_json::json;

use crate::frigate;
use crate::models::event::{self, Event};
use crate::player::{self, EventRef, Range, ranges, timeline};

/// How far around the event the review ranges are computed. Long enough to hold a few ranges on
/// each side of the event, short enough that the recordings call stays a single cheap request.
const REVIEW_WINDOW_SECONDS: f64 = 3.0 * 3600.0;

pub async fn show(Params(id): Params<String>) -> laravel::Result<Response> {
    let Some(event) = Event::query().filter(Event::id.eq(&id)).first().await? else {
        return Err(laravel::abort(404));
    };

    let Some(end) = event.end_time else {
        return Ok(Json(json!({
            "error": {
                "code": "event_in_progress",
                "message": "The event is still in progress; playback is available when it ends.",
            }
        }))
        .with_status(StatusCode::UNPROCESSABLE_ENTITY));
    };

    let client = match frigate::shared() {
        Ok(client) => client,
        Err(error) => {
            return Ok(Json(json!({
                "error": { "code": "frigate_unavailable", "message": error.to_string() }
            }))
            .with_status(StatusCode::SERVICE_UNAVAILABLE));
        }
    };

    let now = laravel::now().timestamp().as_second() as f64;
    let window_from = event.start_time - REVIEW_WINDOW_SECONDS;
    // A finished event always ends before `now`; `max(end)` only guards against a skewed clock.
    let window_to = (end + REVIEW_WINDOW_SECONDS).min(now).max(end);

    let (markers, segments) = tokio::join!(
        event::markers(&event.camera, window_from, window_to),
        client.recordings(&event.camera, window_from, window_to),
    );
    let markers = markers?;

    let segments = match segments {
        Ok(segments) => timeline::overlapping(segments, window_from, window_to),
        Err(frigate::Error::NotFound) => Vec::new(),
        Err(error) => return Ok(error_response(error)),
    };
    // Spans only need clip boundaries; the playlist durations are irrelevant here and would cost a
    // second request for every range in the window.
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

    // An event with no recording at all keeps the event-playlist fallback of `playback`.
    let playback = match current_range_index {
        Some(index) => player::playback_range(client, reference, merged[index].start, merged[index].end).await,
        None => player::playback(client, reference).await,
    };

    let playback = match playback {
        Ok(playback) => playback,
        Err(error) => return Ok(error_response(error)),
    };

    Ok(Json(ReviewResponse {
        playback,
        camera: event.camera,
        ranges: merged,
        current_range_index,
        markers,
    })
    .with_header("cache-control", "private, max-age=10"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewResponse {
    #[serde(flatten)]
    playback: player::Playback,
    camera: String,
    ranges: Vec<Range>,
    current_range_index: Option<usize>,
    markers: Vec<event::Marker>,
}

fn error_response(error: frigate::Error) -> Response {
    let status = match error {
        frigate::Error::NotFound => StatusCode::NOT_FOUND,
        frigate::Error::Invalid(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::BAD_GATEWAY,
    };

    Json(json!({
        "error": { "code": "frigate_error", "message": error.to_string() }
    }))
    .with_status(status)
}
