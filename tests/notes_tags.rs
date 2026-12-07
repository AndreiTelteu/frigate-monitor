//! The notes/tags write path: create and delete a note, attach and detach a reusable tag, the
//! author-only delete rule, the page props that drive the panels, and the audit line every write
//! leaves behind.
//!
//! Frigate is never called; the events are seeded directly from the captured fixture, exactly as
//! the sync would store them.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Arc, Mutex};

use app::frigate::{Event as FrigateEvent, EventList};
use app::models::{FrigateServer, Tag, User, event};
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::json;
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Metadata, Subscriber};

const EVENTS_LIST: &str = include_str!("fixtures/frigate/events-list.json");

fn fixture_events() -> Vec<FrigateEvent> {
    serde_json::from_str::<EventList>(EVENTS_LIST)
        .expect("the fixture is valid")
        .into_iter()
        .collect()
}

async fn seed(events: usize) -> (FrigateServer, Vec<String>) {
    let server = create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .expect("a server row");

    let events = fixture_events().into_iter().take(events).collect::<Vec<_>>();
    let ids = events.iter().map(|event| event.id.clone()).collect();

    event::upsert(server.id, &events).await.expect("the cached events");

    (server, ids)
}

async fn user() -> User {
    User::factory().create().await.expect("a test user")
}

#[laravel::test]
async fn a_note_is_created_for_the_author_and_read_back_by_the_detail_page(app: Application) {
    let (_, ids) = seed(1).await;
    let event_id = &ids[0];
    let author = user().await;

    let response = app
        .post(format!("/api/events/{event_id}/notes"))
        .acting_as(&author)
        .json(json!({ "body": "checked the gate" }))
        .await;

    response.assert_created();

    let body = response.json();
    let note_id = body["note"]["id"].as_u64().expect("the stored id");

    assert_eq!(body["note"]["body"], json!("checked the gate"));
    assert_eq!(body["note"]["mine"], json!(true));
    app.assert_database_has(
        "event_notes",
        json!({
            "id": note_id,
            "event_id": event_id,
            "user_id": author.id,
            "body": "checked the gate",
        }),
    )
    .await;

    app.get(format!("/events/{event_id}"))
        .acting_as(&author)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Events/Show")
        .has_count("notes", 1)
        .equals("notes.0.body", "checked the gate")
        .equals("notes.0.mine", true)
        .has("csrfToken")
        .etc();
}

#[laravel::test]
async fn a_blank_note_is_rejected_before_anything_is_stored(app: Application) {
    let (_, ids) = seed(1).await;

    app.post(format!("/api/events/{}/notes", ids[0]))
        .acting_as(&user().await)
        .json(json!({ "body": "   " }))
        .await
        .assert_unprocessable()
        .assert_invalid(&["body"]);

    app.assert_database_count("event_notes", 0).await;
}

#[laravel::test]
async fn a_note_can_only_be_deleted_by_its_author_and_a_repeat_delete_still_succeeds(app: Application) {
    let (_, ids) = seed(1).await;
    let event_id = &ids[0];
    let author = user().await;
    let other = user().await;

    let created = app
        .post(format!("/api/events/{event_id}/notes"))
        .acting_as(&author)
        .json(json!({ "body": "watch the driveway" }))
        .await
        .assert_created()
        .json();
    let note_id = created["note"]["id"].as_u64().expect("the stored id");

    app.delete(format!("/api/events/{event_id}/notes/{note_id}"))
        .acting_as(&other)
        .await
        .assert_no_content();
    app.assert_database_count("event_notes", 1).await;

    app.delete(format!("/api/events/{event_id}/notes/{note_id}"))
        .acting_as(&author)
        .await
        .assert_no_content();
    app.assert_database_count("event_notes", 0).await;

    app.delete(format!("/api/events/{event_id}/notes/{note_id}"))
        .acting_as(&author)
        .await
        .assert_no_content();
}

#[laravel::test]
async fn a_new_tag_is_created_once_and_reused_across_events(app: Application) {
    let (server, ids) = seed(2).await;
    let author = user().await;

    let first = app
        .post(format!("/api/events/{}/tags", ids[0]))
        .acting_as(&author)
        .json(json!({ "name": "delivery", "color": "#ff8800" }))
        .await
        .assert_created()
        .json();
    let tag_id = first["tag"]["id"].as_u64().expect("the stored tag");

    assert_eq!(first["tag"]["name"], json!("delivery"));
    assert_eq!(first["tag"]["color"], json!("#ff8800"));

    let second = app
        .post(format!("/api/events/{}/tags", ids[1]))
        .acting_as(&author)
        .json(json!({ "name": "delivery", "color": "#00aa88" }))
        .await
        .assert_created()
        .json();

    assert_eq!(
        second["tag"]["id"].as_u64(),
        Some(tag_id),
        "the same name reuses the server's tag instead of inserting a duplicate"
    );
    assert_eq!(
        second["tag"]["color"],
        json!("#ff8800"),
        "an existing tag keeps the colour it was created with"
    );

    app.assert_database_count("tags", 1).await;
    app.assert_database_has("tags", json!({ "server_id": server.id, "name": "delivery" }))
        .await;
    app.assert_database_count("event_tags", 2).await;

    app.get(format!("/events/{}", ids[0]))
        .acting_as(&author)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Events/Show")
        .has_count("tags", 1)
        .equals("tags.0.name", "delivery")
        .equals("tags.0.color", "#ff8800")
        .has_count("availableTags", 1)
        .etc();
}

#[laravel::test]
async fn an_existing_tag_can_be_attached_and_detached_idempotently(app: Application) {
    let (server, ids) = seed(1).await;
    let event_id = &ids[0];
    let author = user().await;
    let existing = create!(Tag {
        server_id: server.id,
        name: "checked",
        color: Some("#1e90ff"),
    })
    .await
    .expect("a tag row");

    app.post(format!("/api/events/{event_id}/tags"))
        .acting_as(&author)
        .json(json!({ "tag_id": existing.id }))
        .await
        .assert_created()
        .assert_json(json!({ "tag": { "id": existing.id, "name": "checked" } }));

    app.assert_database_count("event_tags", 1).await;
    app.assert_database_count("tags", 1).await;

    app.delete(format!("/api/events/{event_id}/tags/{}", existing.id))
        .acting_as(&author)
        .await
        .assert_no_content();
    app.assert_database_count("event_tags", 0).await;

    app.delete(format!("/api/events/{event_id}/tags/{}", existing.id))
        .acting_as(&author)
        .await
        .assert_no_content();
    app.assert_database_count("tags", 1).await;
}

#[laravel::test]
async fn a_tag_from_another_server_cannot_be_attached(app: Application) {
    let (_, ids) = seed(1).await;
    let author = user().await;
    let other_server = create!(FrigateServer {
        name: "cabin",
        base_url: "http://cabin.nvr:5000",
        is_active: false,
    })
    .await
    .expect("a second server");
    let foreign = create!(Tag {
        server_id: other_server.id,
        name: "cabin-only",
    })
    .await
    .expect("a tag on the other server");

    app.post(format!("/api/events/{}/tags", ids[0]))
        .acting_as(&author)
        .json(json!({ "tag_id": foreign.id }))
        .await
        .assert_unprocessable()
        .assert_invalid(&["tag_id"]);

    app.assert_database_count("event_tags", 0).await;
    app.assert_database_has("tags", json!({ "id": foreign.id })).await;
}

#[laravel::test]
async fn an_unknown_event_cannot_receive_annotations(app: Application) {
    let author = user().await;

    app.post("/api/events/does-not-exist/notes")
        .acting_as(&author)
        .json(json!({ "body": "orphan" }))
        .await
        .assert_not_found();

    app.post("/api/events/does-not-exist/tags")
        .acting_as(&author)
        .json(json!({ "name": "orphan" }))
        .await
        .assert_not_found();

    app.assert_database_count("event_notes", 0).await;
    app.assert_database_count("tags", 0).await;
}

#[laravel::test]
async fn annotation_writes_need_a_session(app: Application) {
    let (_, ids) = seed(1).await;

    app.post(format!("/api/events/{}/notes", ids[0]))
        .json(json!({ "body": "not mine" }))
        .await
        .assert_unauthorized();

    app.delete(format!("/api/events/{}/notes/1", ids[0]))
        .await
        .assert_redirect();

    app.assert_database_count("event_notes", 0).await;
}

#[laravel::test]
async fn every_annotation_write_leaves_an_audit_line(app: Application) {
    let (_, ids) = seed(2).await;
    let event_id = &ids[0];
    let author = user().await;
    let captured = capture();

    let note = app
        .post(format!("/api/events/{event_id}/notes"))
        .acting_as(&author)
        .json(json!({ "body": "audited" }))
        .await
        .assert_created()
        .json();
    let note_id = note["note"]["id"].as_u64().expect("the stored note");

    app.delete(format!("/api/events/{event_id}/notes/{note_id}"))
        .acting_as(&author)
        .await
        .assert_no_content();

    let tag = app
        .post(format!("/api/events/{event_id}/tags"))
        .acting_as(&author)
        .json(json!({ "name": "audited", "color": "#123456" }))
        .await
        .assert_created()
        .json();
    let tag_id = tag["tag"]["id"].as_u64().expect("the stored tag");

    app.delete(format!("/api/events/{event_id}/tags/{tag_id}"))
        .acting_as(&author)
        .await
        .assert_no_content();

    let lines = captured.lines();
    let action = |name: &str| {
        lines
            .iter()
            .find(|line| line.get("action").map(String::as_str) == Some(name))
            .unwrap_or_else(|| panic!("no audit line for {name}: {lines:#?}"))
    };

    for name in ["event.note.create", "event.note.delete"] {
        let line = action(name);

        assert_eq!(line.get("user_id"), Some(&author.id.to_string()), "{name}");
        assert_eq!(line.get("event_id"), Some(event_id), "{name}");
        assert_eq!(line.get("subject"), Some(&"note".to_owned()), "{name}");
        assert_eq!(line.get("subject_id"), Some(&note_id.to_string()), "{name}");
        assert!(
            line.get("ip").is_some_and(|ip| !ip.is_empty()),
            "{name} must record the caller's address"
        );
    }

    let create = action("event.tag.create");
    assert_eq!(create.get("subject_id"), Some(&tag_id.to_string()));
    assert_eq!(create.get("event_id"), Some(event_id));

    let detach = action("event.tag.detach");
    assert_eq!(detach.get("subject_id"), Some(&tag_id.to_string()));
    assert_eq!(detach.get("user_id"), Some(&author.id.to_string()));
}

/// A process-wide tracing subscriber that keeps each event's fields and the thread that emitted
/// it. The test binary runs tests in parallel, so installing it globally (once) keeps the callsite
/// enabled for every thread, and [`Captured::lines`] narrows the result to this test's thread.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<Line>>>);

struct Line {
    thread: std::thread::ThreadId,
    fields: BTreeMap<String, String>,
}

fn capture() -> &'static Captured {
    static CAPTURE: std::sync::OnceLock<Captured> = std::sync::OnceLock::new();

    CAPTURE.get_or_init(|| {
        let capture = Captured::default();
        let _ = tracing::subscriber::set_global_default(capture.clone());

        capture
    })
}

impl Captured {
    fn lines(&self) -> Vec<BTreeMap<String, String>> {
        let thread = std::thread::current().id();

        self.0
            .lock()
            .expect("the capture lock")
            .iter()
            .filter(|line| line.thread == thread)
            .map(|line| line.fields.clone())
            .collect()
    }
}

impl Subscriber for Captured {
    fn enabled(&self, _: &Metadata<'_>) -> bool {
        true
    }

    fn new_span(&self, _: &Attributes<'_>) -> Id {
        Id::from_u64(1)
    }

    fn record(&self, _: &Id, _: &Record<'_>) {}

    fn record_follows_from(&self, _: &Id, _: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let mut fields = Fields(BTreeMap::new());

        event.record(&mut fields);
        self.0.lock().expect("the capture lock").push(Line {
            thread: std::thread::current().id(),
            fields: fields.0,
        });
    }

    fn enter(&self, _: &Id) {}

    fn exit(&self, _: &Id) {}
}

struct Fields(BTreeMap<String, String>);

impl Visit for Fields {
    fn record_str(&mut self, field: &Field, value: &str) {
        self.0.insert(field.name().to_owned(), value.to_owned());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.0.insert(field.name().to_owned(), value.to_string());
    }

    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        self.0.insert(field.name().to_owned(), format!("{value:?}"));
    }
}
