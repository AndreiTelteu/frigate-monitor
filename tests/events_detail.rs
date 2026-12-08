//! The event detail page: a deep link must render from the local row, an unknown id must land on
//! the Error page, and the page must not be readable without a session.

use app::frigate::{Event as FrigateEvent, EventList};
use app::models::{FrigateServer, User, event};
use laravel::model::create;
use laravel::testing::prelude::*;

const EVENTS_LIST: &str = include_str!("fixtures/frigate/events-list.json");

async fn seed_event() -> String {
    let server = create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .unwrap();

    let event: FrigateEvent = serde_json::from_str::<EventList>(EVENTS_LIST)
        .unwrap()
        .into_iter()
        .next()
        .expect("the fixture has events");

    let id = event.id.clone();
    event::upsert(server.id, std::slice::from_ref(&event)).await.unwrap();

    id
}

#[laravel::test]
async fn the_detail_page_renders_from_the_local_row(app: Application) {
    let id = seed_event().await;
    let user = User::factory().create().await.unwrap();

    app.get(format!("/events/{id}"))
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Events/Show")
        .has("event")
        .equals("event.id", &id)
        .equals("event.camera", "curte")
        // The page never waits for the NVR: it carries media paths, not the derived playback body.
        .has("snapshotUrl")
        .has("clipUrl")
        .missing("playback")
        .missing("playbackError")
        .has("neighbors")
        .has("notes")
        .has_count("notes", 0)
        .has("tags")
        .etc();
}

#[laravel::test]
async fn an_unknown_event_lands_on_the_error_page(app: Application) {
    let user = User::factory().create().await.unwrap();

    app.get("/events/does-not-exist")
        .acting_as(&user)
        .await
        .assert_not_found();
}

#[laravel::test]
async fn the_detail_page_requires_a_session(app: Application) {
    let id = seed_event().await;

    app.get(format!("/events/{id}")).await.assert_redirect();
}
