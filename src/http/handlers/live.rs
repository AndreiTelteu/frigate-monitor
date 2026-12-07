//! `GET /live`: the live camera grid, opened from the same catalogue `GET /api/live/cameras`
//! serves.
//!
//! The grid layout is a client preference for now: it lives in `localStorage` and the server only
//! sends the default, because a per-user server-side preference belongs to PBI 025. Everything a
//! tile needs to start — camera, its go2rtc stream per variant and the reported codecs — is a
//! prop, so the first frame does not wait for a second request.

use laravel::inertia::{self, Page, props};

use crate::http::handlers::api::live::{Catalogue, DEFAULT_LAYOUT, LATENCY_MODE};

pub async fn index() -> laravel::Result<Page> {
    let catalogue = Catalogue::load().await?;

    Ok(inertia::render(
        "Live/Index",
        props! {
            cameras => catalogue.cameras,
            streams => catalogue.streams,
            codecs => catalogue.codecs,
            layout => DEFAULT_LAYOUT,
            latencyMode => LATENCY_MODE,
            go2rtcStatus => catalogue.go2rtc,
        },
    ))
}
