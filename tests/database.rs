//! Database behaviour for the local read model: the event upsert, its generated columns, JSONB
//! passthrough, and the cascades that keep notes and tags attached to a cached event.

use app::frigate::{Event as FrigateEvent, EventList};
use app::models::{
    EventNote, FrigateServer, Tag,
    event::{self, Event},
    tag,
};
use laravel::db::{self, col};
use laravel::model::create;
use laravel::testing::prelude::*;
use laravel::time::{Timestamp, ToSpan};
use serde_json::json;

const EVENTS_LIST: &str = include_str!("fixtures/frigate/events-list.json");

fn fixture_events() -> Vec<FrigateEvent> {
    serde_json::from_str::<EventList>(EVENTS_LIST)
        .unwrap()
        .into_iter()
        .collect()
}

async fn server() -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .unwrap()
}

#[laravel::test]
async fn upserting_the_same_event_twice_keeps_one_row_and_bumps_updated_at(app: Application) {
    let server = server().await;
    let mut event = fixture_events().remove(0);

    event::upsert(server.id, std::slice::from_ref(&event)).await.unwrap();
    let first = Event::find_or_fail(event.id.clone()).await.unwrap();

    app.travel(1.second());
    event.end_time = Some(1_796_379_600.5);

    event::upsert(server.id, std::slice::from_ref(&event)).await.unwrap();
    let second = Event::find_or_fail(event.id.clone()).await.unwrap();

    app.assert_database_count("events", 1).await;
    assert!(
        second.updated_at > first.updated_at,
        "updated_at must move forward: {:?} -> {:?}",
        first.updated_at,
        second.updated_at
    );
    assert_eq!(second.created_at, first.created_at);
    assert_eq!(second.end_time, Some(1_796_379_600.5));
}

#[laravel::test]
async fn started_at_is_generated_from_the_epoch_start_time(_app: Application) {
    let server = server().await;
    let event = fixture_events().remove(0);
    let id = event.id.clone();

    event::upsert(server.id, &[event]).await.unwrap();

    let stored = Event::find_or_fail(id.clone()).await.unwrap();
    let expected = Timestamp::from_nanosecond(1_796_379_544_703_305_000).unwrap();

    assert_eq!(stored.start_time, 1_796_379_544.703_305);
    assert_eq!(stored.started_at, expected);

    let derived = db::query!("SELECT started_at = to_timestamp(start_time) FROM events WHERE id = {id}")
        .scalar::<bool>()
        .await
        .unwrap()
        .unwrap();

    assert!(derived, "started_at must equal to_timestamp(start_time)");
}

#[laravel::test]
async fn event_data_keeps_untyped_frigate_fields(_app: Application) {
    let server = server().await;
    let event = fixture_events().remove(0);
    let id = event.id.clone();

    event::upsert(server.id, &[event]).await.unwrap();

    let stored = Event::find_or_fail(id).await.unwrap();

    assert_eq!(stored.data["type"], json!("object"));
    assert_eq!(stored.data["max_severity"], json!("alert"));
    assert_eq!(stored.data["snapshot_area"], json!(90202));
    assert_eq!(stored.zones, json!([]));
    assert!(stored.bounding_box.is_none());
}

#[laravel::test]
async fn search_indexes_label_description_and_plate(_app: Application) {
    let server = server().await;
    let mut event = fixture_events().remove(0);
    let id = event.id.clone();

    let data = event.data.as_mut().unwrap();
    data.description = Some("a red delivery van".to_owned());
    data.recognized_license_plate = Some("B-123-ABC".to_owned());

    event::upsert(server.id, std::slice::from_ref(&event)).await.unwrap();

    for term in ["person", "delivery van", "B-123-ABC"] {
        let found = db::query!("SELECT search @@ plainto_tsquery('simple', {term}) FROM events WHERE id = {id}")
            .scalar::<bool>()
            .await
            .unwrap()
            .unwrap();

        assert!(found, "search must match {term}");
    }
}

#[laravel::test]
async fn deleting_an_event_cascades_to_its_notes_and_tags(app: Application) {
    let server = server().await;
    let event = fixture_events().remove(0);
    let id = event.id.clone();

    event::upsert(server.id, &[event]).await.unwrap();

    let note = create!(EventNote {
        server_id: server.id,
        event_id: &id,
        body: "known neighbour",
    })
    .await
    .unwrap();

    let tag = create!(Tag {
        server_id: server.id,
        name: "delivery",
    })
    .await
    .unwrap();

    tag::attach(&id, tag.id).await.unwrap();

    assert!(Event::find_or_fail(id.clone()).await.is_ok());
    assert!(EventNote::find_or_fail(note.id).await.is_ok());

    db::table("events").filter(col("id").eq(&id)).delete().await.unwrap();

    app.assert_database_count("events", 0).await;
    app.assert_database_count("event_notes", 0).await;
    app.assert_database_count("event_tags", 0).await;
    app.assert_database_count("tags", 1).await;
}
