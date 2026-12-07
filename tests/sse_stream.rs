//! `GET /api/stream`: what the SSE endpoint announces, in which shape, and with which headers.
//!
//! The wire behaviour itself (reconnect, fallback to polling, merging without a refetch) belongs to
//! the browser's `EventSource` and the client store, so it is tested in
//! `resources/js/lib/events-store.test.ts`. What is left for Rust is the contract: a row committed
//! by sync reaches a subscriber as exactly the JSON `GET /api/events` returns, the health message
//! matches `/api/health`, and the response tells nginx not to buffer it.

use std::time::Duration;

use app::frigate::{Event as FrigateEvent, EventData};
use app::http::handlers::api::stream as sse;
use app::http::handlers::event_feed::EventItem;
use app::models::FrigateServer;
use app::models::event::{self, Filters};
use app::sync::{state, store, stream};
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::json;
use tokio::sync::broadcast::Receiver;

fn sample(id: &str, end_time: Option<f64>) -> FrigateEvent {
    FrigateEvent {
        id: id.to_owned(),
        camera: "curte".to_owned(),
        label: "person".to_owned(),
        zones: vec!["driveway".to_owned()],
        start_time: 1_700_000_000.0,
        end_time,
        has_clip: true,
        has_snapshot: true,
        plus_id: None,
        retain_indefinitely: false,
        sub_label: Some("alice".to_owned()),
        top_score: Some(0.82),
        false_positive: Some(false),
        bounding_box: Some(vec![0.1, 0.2, 0.3, 0.4]),
        data: Some(EventData::default()),
        thumbnail: None,
        extra: Default::default(),
    }
}

async fn server() -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .unwrap()
}

/// The next message about `id`. Other tests in this binary publish into the same process-wide
/// channel, so every assertion waits for its own event instead of assuming it is next in line.
async fn message_about(receiver: &mut Receiver<stream::Message>, id: &str) -> stream::Message {
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let message = receiver.recv().await.expect("the stream channel outlives the test");

            if message.data["id"] == json!(id) {
                return message;
            }
        }
    })
    .await
    .expect("the event is announced")
}

#[laravel::test]
async fn the_stream_needs_a_session(app: Application) {
    app.get("/api/stream").await.assert_redirect();
}

#[laravel::test]
async fn sse_announces_every_written_event_in_the_api_shape(_app: Application) {
    let server = server().await;
    let mut receiver = stream::subscribe();

    let finished = sample("1700000000.000000-aaaaaa", Some(1_700_000_012.0));
    let running = sample("1700000100.000000-bbbbbb", None);
    // Frigate omits what it has no value for; the read model normalizes `false_positive` to `false`
    // and `data` to `{}`, so the announced row must do the same.
    let bare = FrigateEvent {
        id: "1700000200.000000-cccccc".to_owned(),
        sub_label: None,
        zones: Vec::new(),
        top_score: None,
        false_positive: None,
        bounding_box: None,
        data: None,
        ..sample("1700000200.000000-cccccc", None)
    };

    store::upsert(server.id, &[finished.clone(), running.clone(), bare.clone()])
        .await
        .expect("the batch is written");

    let finished_message = message_about(&mut receiver, &finished.id).await;
    let running_message = message_about(&mut receiver, &running.id).await;
    let bare_message = message_about(&mut receiver, &bare.id).await;

    assert_eq!(finished_message.event, stream::EVENT_END);
    assert_eq!(running_message.event, stream::EVENT_UPSERT);
    assert_eq!(bare_message.event, stream::EVENT_UPSERT);

    // The stream and the feed must not drift: read the same rows back through `/api/events` and
    // compare the payload with the row the API would have returned.
    let feed = event::feed(&Filters::default(), Some(server.id))
        .await
        .expect("the feed reads the just-written rows");

    for (id, announced) in [
        (&finished.id, finished_message),
        (&running.id, running_message),
        (&bare.id, bare_message),
    ] {
        let row = feed
            .items
            .iter()
            .find(|row| &row.id == id)
            .expect("the upsert is readable");

        assert_eq!(
            announced.data,
            serde_json::to_value(EventItem::from(row.clone())).unwrap()
        );
    }
}

#[laravel::test]
async fn sse_announces_the_sync_status_after_a_cycle(_app: Application) {
    let server = server().await;
    let mut receiver = stream::subscribe();
    let health = state::Health::new();

    health.record(&state::Report {
        server_id: server.id,
        server: &server.name,
        now: 1_000,
        rows: 7,
        duration_ms: 42,
        degraded_cameras: vec!["garage".to_owned()],
        error: Some("frigate request timed out".to_owned()),
    });

    let message = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let message = receiver.recv().await.expect("the stream channel outlives the test");

            if message.event == stream::SYNC_STATUS {
                return message;
            }
        }
    })
    .await
    .expect("the cycle is announced");

    assert_eq!(message.data["ok"], json!(false));
    assert_eq!(message.data["lastSyncAt"], json!(null));
    assert_eq!(message.data["servers"][0]["server"], json!("home"));
    assert_eq!(message.data["servers"][0]["consecutiveFailures"], json!(1));
    assert_eq!(message.data["servers"][0]["degradedCameras"], json!(["garage"]));
}

#[laravel::test]
async fn the_sse_response_is_an_unbuffered_event_stream(_app: Application) {
    let response = laravel::http::IntoResponse::into_response(sse::index().await);

    assert_eq!(response.headers()["content-type"], "text/event-stream");
    assert_eq!(response.headers()["cache-control"], "no-cache");
    assert_eq!(response.headers()["x-accel-buffering"], "no");
}
