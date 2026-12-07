//! `GET /api/events/{id}/playback`: the one JSON the player needs for one event.
//!
//! Every media URL is built here, server-side, as the `/frigate/...` proxy path — the browser
//! never assembles a Frigate URL and never sees `/api/vod/.../master.m3u8`. The HLS range is
//! pinned to `main` when the build serves pinned ranges (0.18.4 does not) and falls back to the
//! unpinned range or the event's own playlist. `timelines` describes whichever manifest `hlsUrl`
//! points at, so `manifestTime` stays exact.

use laravel::prelude::*;
use serde_json::json;

use crate::frigate;
use crate::models::event::Event;
use crate::player::{self, EventRef};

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

    let playback = match player::playback(
        client,
        EventRef {
            id: &event.id,
            camera: &event.camera,
            start: event.start_time,
            end,
        },
    )
    .await
    {
        Ok(playback) => playback,
        Err(error) => {
            let status = match error {
                frigate::Error::NotFound => StatusCode::NOT_FOUND,
                frigate::Error::Invalid(_) => StatusCode::BAD_REQUEST,
                _ => StatusCode::BAD_GATEWAY,
            };

            return Ok(Json(json!({
                "error": { "code": "frigate_error", "message": error.to_string() }
            }))
            .with_status(status));
        }
    };

    Ok(Json(playback).with_header("cache-control", "private, max-age=10"))
}
