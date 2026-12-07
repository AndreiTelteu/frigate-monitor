use laravel::inertia::{self, Page, props};

use crate::frigate::{self, SPIKE_EVENT_LIMIT, vod_url};

// SPIKE (PBI 001): one Inertia page backed by a direct Frigate request. Replaced
// by the indexed read model from PBI 014 and the pages from 005/011/015.
pub async fn index() -> Page {
    let spike = frigate::fetch_recent_events().await;
    let video_src = spike
        .events
        .first()
        .map(|event| vod_url(&spike.vod_base_url, &event.id));

    inertia::render(
        "Events/Index",
        props! {
            events => spike.events,
            error => spike.error,
            frigateBaseUrl => spike.frigate_base_url,
            videoSrc => video_src,
            eventLimit => SPIKE_EVENT_LIMIT,
        },
    )
}
