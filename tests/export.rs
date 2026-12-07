//! `GET /api/events/{event}/export`: the JSON download, its file name, and what it must not
//! contain.
//!
//! The export reads the local read model, so these tests seed events and annotations directly and
//! never need a Frigate stub. The two things worth guarding are the contract a consumer reads
//! (`Content-Type`, camelCase fields, notes and tags) and the file name, which is derived from an
//! upstream camera string and therefore has to survive hostile input.

use app::frigate::{Event as FrigateEvent, EventData, EventList};
use app::models::event;
use app::models::tag;
use app::models::{EventNote, FrigateServer, Tag, User};
use laravel::model::create;
use laravel::testing::prelude::*;

const EVENTS_LIST: &str = include_str!("fixtures/frigate/events-list.json");

async fn server() -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .unwrap()
}

async fn seed_fixture() -> (FrigateServer, String) {
    let server = server().await;
    let event = serde_json::from_str::<EventList>(EVENTS_LIST)
        .unwrap()
        .into_iter()
        .next()
        .expect("the fixture has events");
    let id = event.id.clone();

    event::upsert(server.id, std::slice::from_ref(&event)).await.unwrap();

    (server, id)
}

fn sample(id: &str, camera: &str, start_time: f64) -> FrigateEvent {
    FrigateEvent {
        id: id.to_owned(),
        camera: camera.to_owned(),
        label: "person".to_owned(),
        zones: Vec::new(),
        start_time,
        end_time: Some(start_time + 10.0),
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
async fn the_export_is_a_json_download_with_the_notes_and_tags(app: Application) {
    let (server, id) = seed_fixture().await;
    let user = User::factory().create().await.unwrap();

    create!(EventNote {
        server_id: server.id,
        event_id: &id,
        body: "checked the gate",
    })
    .await
    .unwrap();
    let tag = create!(Tag {
        server_id: server.id,
        name: "delivery",
        color: Some("#ff8800"),
    })
    .await
    .unwrap();
    tag::attach(&id, tag.id).await.unwrap();

    let response = app.get(format!("/api/events/{id}/export")).acting_as(&user).await;

    response
        .assert_ok()
        .assert_header("content-type", "application/json")
        .assert_header_contains("content-disposition", "attachment")
        .assert_download("curte_1796379544.json");

    let body = response.json();

    assert_eq!(body["schemaVersion"], 1);
    assert_eq!(body["event"]["id"].as_str(), Some(id.as_str()));
    assert_eq!(body["event"]["camera"].as_str(), Some("curte"));
    assert_eq!(body["event"]["label"].as_str(), Some("person"));
    assert!((body["event"]["startTime"].as_f64().unwrap() - 1796379544.703305).abs() < 0.001);
    assert!((body["event"]["durationSeconds"].as_f64().unwrap() - 14.260932).abs() < 0.001);
    assert_eq!(body["notes"][0]["body"].as_str(), Some("checked the gate"));
    assert_eq!(body["tags"][0]["name"].as_str(), Some("delivery"));
    assert_eq!(body["tags"][0]["color"].as_str(), Some("#ff8800"));
    let expected_link = format!("/events/{id}");
    assert_eq!(body["links"]["event"].as_str(), Some(expected_link.as_str()));

    // Nothing internal travels with the document: no Frigate path, host, server id or token.
    let text = response.text();
    assert!(!text.contains("/frigate/"), "the export leaked a proxy path: {text}");
    assert!(!text.contains("cogealac"), "the export leaked the NVR host: {text}");
    assert!(
        !text.contains("serverId"),
        "the export leaked the local server id: {text}"
    );
    assert!(!text.contains("clipUrl"), "the export leaked a media URL: {text}");
}

#[laravel::test]
async fn the_export_file_name_cannot_escape_the_download_directory(app: Application) {
    let server = server().await;
    let event = sample("hostile-1", "../evil/..\\cam", 100.0);

    event::upsert(server.id, std::slice::from_ref(&event)).await.unwrap();

    let user = User::factory().create().await.unwrap();
    let response = app.get("/api/events/hostile-1/export").acting_as(&user).await;

    response.assert_ok().assert_download("___evil____cam_100.json");

    let disposition = response.header("content-disposition").unwrap();

    assert!(!disposition.contains('/'), "path separator in {disposition}");
    assert!(!disposition.contains('\\'), "path separator in {disposition}");
    assert!(!disposition.contains(".."), "traversal marker in {disposition}");
}

#[laravel::test]
async fn an_unknown_event_has_nothing_to_export(app: Application) {
    let user = User::factory().create().await.unwrap();

    app.get("/api/events/does-not-exist/export")
        .acting_as(&user)
        .await
        .assert_not_found();
}

#[laravel::test]
async fn the_export_requires_a_session(app: Application) {
    let (_server, id) = seed_fixture().await;

    app.get(format!("/api/events/{id}/export")).await.assert_redirect();
}
