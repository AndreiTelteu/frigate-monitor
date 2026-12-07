use laravel::inertia::{self, Page, props};

use crate::frigate::{self, Event, EventQuery, EventSort};

const EVENT_LIMIT: u32 = 10;

// SPIKE (PBI 001): one Inertia page backed by the typed client from PBI 005. Replaced by
// the indexed read model from PBI 014 and the pages from 011/015.
pub async fn index() -> Page {
    let query = EventQuery {
        limit: Some(EVENT_LIMIT),
        sort: Some(EventSort::DateDesc),
        ..EventQuery::default()
    };

    let (events, error, frigate_base_url) = match frigate::shared() {
        Ok(client) => {
            let base_url = client.base_url().to_owned();

            match client.events(&query).await {
                Ok(list) => (list.into_iter().collect::<Vec<Event>>(), None, base_url),
                Err(error) => (Vec::new(), Some(format!("Frigate request failed: {error}")), base_url),
            }
        }
        Err(error) => (Vec::new(), Some(format!("Frigate unreachable: {error}")), String::new()),
    };

    let vod_base_url = frigate::vod_base_url(&frigate_base_url);
    let video_src = events.first().map(|event| frigate::vod_url(&vod_base_url, &event.id));

    inertia::render(
        "Events/Index",
        props! {
            events => events,
            error => error,
            frigateBaseUrl => frigate_base_url,
            videoSrc => video_src,
            eventLimit => EVENT_LIMIT,
        },
    )
}
