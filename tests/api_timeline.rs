//! The two player endpoints at the HTTP boundary: strict query validation, the local marker
//! projection, and the 404/422 paths that must not depend on Frigate being reachable.

use app::frigate::{Event as FrigateEvent, EventData};
use app::models::FrigateServer;
use app::models::User;
use app::models::event::{self, Marker};
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::json;

async fn server() -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .unwrap()
}

fn sample(id: &str, camera: &str, label: &str, start_time: f64, end_time: Option<f64>) -> FrigateEvent {
    FrigateEvent {
        id: id.to_owned(),
        camera: camera.to_owned(),
        label: label.to_owned(),
        zones: Vec::new(),
        start_time,
        end_time,
        has_clip: true,
        has_snapshot: true,
        plus_id: None,
        retain_indefinitely: false,
        sub_label: None,
        top_score: Some(0.8),
        false_positive: Some(false),
        bounding_box: None,
        data: Some(EventData::default()),
        thumbnail: None,
        extra: Default::default(),
    }
}

#[laravel::test]
async fn markers_come_from_the_local_events_of_the_interval(app: Application) {
    let server = server().await;

    event::upsert(
        server.id,
        &[
            sample("a", "curte", "person", 100.0, Some(110.0)),
            sample("b", "curte", "car", 200.0, Some(210.0)),
            sample("c", "garden", "person", 150.0, Some(160.0)),
            sample("d", "curte", "person", 400.0, Some(410.0)),
            sample("e", "curte", "dog", 190.0, None),
        ],
    )
    .await
    .unwrap();

    let markers = event::markers("curte", 140.0, 250.0).await.unwrap();

    assert_eq!(
        markers.iter().map(|marker| marker.id.as_str()).collect::<Vec<_>>(),
        vec!["e", "b"]
    );
    assert_eq!(
        markers,
        vec![
            Marker {
                id: "e".to_owned(),
                start_time: 190.0,
                end_time: None,
                label: "dog".to_owned(),
            },
            Marker {
                id: "b".to_owned(),
                start_time: 200.0,
                end_time: Some(210.0),
                label: "car".to_owned(),
            },
        ]
    );

    let _ = app;
}

#[laravel::test]
async fn the_timeline_endpoint_rejects_invalid_queries(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    for (query, field) in [
        ("", "camera"),
        ("?camera=", "camera"),
        ("?camera=a/b&from=1&to=2", "camera"),
        ("?camera=curte", "from"),
        ("?camera=curte&from=abc&to=2", "from"),
        ("?camera=curte&from=1", "to"),
        ("?camera=curte&from=1&to=abc", "to"),
        ("?camera=curte&from=2&to=2", "from"),
        ("?camera=curte&from=3&to=2", "from"),
        ("?camera=curte&from=1&to=200000", "to"),
    ] {
        let response = app.get(format!("/api/timeline{query}")).acting_as(&user).await;
        response.assert_unprocessable();

        let body = response.json();
        assert_eq!(body["error"]["code"], json!("invalid_query"), "query {query}");

        assert!(
            body["error"]["details"][field]
                .as_array()
                .is_some_and(|messages| !messages.is_empty()),
            "no `{field}` detail for {query}: {body}"
        );
    }
}

#[laravel::test]
async fn playback_answers_404_for_an_unknown_event(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    app.get("/api/events/does-not-exist/playback")
        .acting_as(&user)
        .await
        .assert_not_found();
}

#[laravel::test]
async fn playback_refuses_an_event_that_has_not_finished(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    event::upsert(server.id, &[sample("open", "curte", "person", 100.0, None)])
        .await
        .unwrap();

    let response = app.get("/api/events/open/playback").acting_as(&user).await;
    response.assert_unprocessable();
    response.assert_json(json!({
        "error": {
            "code": "event_in_progress",
            "message": "The event is still in progress; playback is available when it ends.",
        }
    }));
}
