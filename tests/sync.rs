//! The sync worker against a fake Frigate: windowed backfill, idempotent upsert, leadership,
//! per-camera isolation and backoff.
//!
//! Every test talks to a wiremock server and the test's own PostgreSQL database; nothing here
//! reaches the real NVR. The fake mirrors Frigate's filter semantics exactly (`start_time > after`,
//! `start_time < before`, `offset`/`limit` paging), because a fake that is laxer than the real
//! server would make the boundary test meaningless.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use app::frigate::{ClientConfig, Event, EventData, FrigateClient};
use app::models::FrigateServer;
use app::models::User;
use app::sync::{backfill, leadership, state, worker};
use laravel::db;
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::{Value, json};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

fn sample(id: &str, start_time: f64) -> Event {
    Event {
        id: id.to_owned(),
        camera: "curte".to_owned(),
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

async fn server() -> worker::Server {
    let row = create!(FrigateServer {
        name: "home",
        base_url: "http://frigate.test:5000",
    })
    .await
    .unwrap();

    worker::Server {
        id: row.id,
        name: row.name,
        base_url: row.base_url,
    }
}

fn client(mock: &MockServer) -> FrigateClient {
    FrigateClient::new(
        ClientConfig::new(mock.uri())
            .with_timeouts(Duration::from_secs(2), Duration::from_secs(2))
            .with_retries(1, Duration::from_millis(1)),
    )
    .unwrap()
}

/// `/api/config` with one enabled camera per name, each tracking `person`.
fn config(cameras: &[&str]) -> Value {
    let cameras = cameras
        .iter()
        .map(|camera| {
            (
                (*camera).to_owned(),
                json!({
                    "name": camera,
                    "enabled": true,
                    "zones": { "driveway": {} },
                    "objects": { "track": ["person"] },
                    "detect": { "width": 1920, "height": 1080 },
                }),
            )
        })
        .collect::<serde_json::Map<_, _>>();

    json!({ "version": "0.18-0", "cameras": cameras })
}

async fn mount_config(mock: &MockServer, cameras: &[&str]) {
    Mock::given(method("GET"))
        .and(path("/api/config"))
        .respond_with(ResponseTemplate::new(200).set_body_json(config(cameras)))
        .mount(mock)
        .await;
}

async fn count_events(server_id: u64) -> i64 {
    db::query!("SELECT count(*) FROM events WHERE server_id = {server_id}")
        .scalar()
        .await
        .unwrap()
        .unwrap_or(0)
}

async fn count_distinct_events(server_id: u64) -> i64 {
    db::query!("SELECT count(DISTINCT id) FROM events WHERE server_id = {server_id}")
        .scalar()
        .await
        .unwrap()
        .unwrap_or(0)
}

async fn stored_ids(server_id: u64) -> Vec<String> {
    db::table("events")
        .filter(db::col("server_id").eq(server_id))
        .order_by(db::col("id").asc())
        .pluck::<String>("id")
        .await
        .unwrap()
}

/// A stand-in for `GET /api/events`: filters, sorts, pages, and remembers which ids it served so a
/// test can prove an event was not fetched twice.
#[derive(Clone)]
struct FakeEvents {
    events: Arc<Mutex<Vec<Event>>>,
    served: Arc<Mutex<Vec<String>>>,
    /// Cameras this fake refuses with a 500, to prove per-camera isolation.
    broken_cameras: Vec<String>,
}

impl FakeEvents {
    fn new(events: Vec<Event>) -> Self {
        Self {
            events: Arc::new(Mutex::new(events)),
            served: Arc::new(Mutex::new(Vec::new())),
            broken_cameras: Vec::new(),
        }
    }

    fn refusing(cameras: &[&str], events: Vec<Event>) -> Self {
        Self {
            broken_cameras: cameras.iter().map(|camera| (*camera).to_owned()).collect(),
            ..Self::new(events)
        }
    }

    fn replace(&self, events: Vec<Event>) {
        *self.events.lock().unwrap() = events;
    }

    fn served_count(&self, id: &str) -> usize {
        self.served
            .lock()
            .unwrap()
            .iter()
            .filter(|served| served.as_str() == id)
            .count()
    }
}

impl Respond for FakeEvents {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let mut after: Option<f64> = None;
        let mut before: Option<f64> = None;
        let mut offset = 0usize;
        let mut limit = 100usize;
        let mut in_progress = false;
        let mut cameras: Vec<String> = Vec::new();

        for (key, value) in request.url.query_pairs() {
            match key.as_ref() {
                "after" => after = value.parse().ok(),
                "before" => before = value.parse().ok(),
                "offset" => offset = value.parse().unwrap_or(0),
                "limit" => limit = value.parse().unwrap_or(100),
                "in_progress" => in_progress = value == "1",
                "cameras" => cameras = value.split(',').map(str::to_owned).collect(),
                _ => {}
            }
        }

        if cameras.iter().any(|camera| self.broken_cameras.contains(camera)) {
            return ResponseTemplate::new(500);
        }

        let mut matching: Vec<Event> = self
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| after.is_none_or(|after| event.start_time > after))
            .filter(|event| before.is_none_or(|before| event.start_time < before))
            .filter(|event| !in_progress || event.end_time.is_none())
            .cloned()
            .collect();

        matching.sort_by(|left, right| {
            left.start_time
                .total_cmp(&right.start_time)
                .then_with(|| left.id.cmp(&right.id))
        });

        let page: Vec<Event> = matching.into_iter().skip(offset).take(limit).collect();

        self.served
            .lock()
            .unwrap()
            .extend(page.iter().map(|event| event.id.clone()));

        ResponseTemplate::new(200).set_body_json(json!(page))
    }
}

async fn mount_events(mock: &MockServer, fake: &FakeEvents) {
    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(fake.clone())
        .mount(mock)
        .await;
}

/// Backfill a range whose internal boundary falls exactly on an event's start time.
#[laravel::test]
async fn backfill_reads_a_boundary_event_once(_app: Application) -> laravel::Result<()> {
    let server = server().await;
    let fake = FakeEvents::new(vec![
        sample("e-100", 100.0),
        // Exactly on the boundary between the window (100, 160) and the window (160, 220).
        sample("e-160", 160.0),
        sample("e-200", 200.0),
    ]);
    let mock = MockServer::start().await;
    mount_events(&mock, &fake).await;

    let report = backfill::run(server.id, &client(&mock), "curte", 100.0, 220.0, 60.0)
        .await
        .unwrap();

    assert_eq!(report.fetched, 3, "every event in the range is downloaded");
    assert_eq!(report.repeated, 0, "no window overlap repeats a row");
    assert_eq!(report.written, 3);

    assert_eq!(fake.served_count("e-100"), 1);
    assert_eq!(
        fake.served_count("e-160"),
        1,
        "the boundary event is fetched exactly once"
    );
    assert_eq!(fake.served_count("e-200"), 1);

    assert_eq!(stored_ids(server.id).await, vec!["e-100", "e-160", "e-200"]);
    assert_eq!(count_distinct_events(server.id).await, 3);

    Ok(())
}

/// 250 events in a single window: three pages of 100, and nothing lost or doubled.
#[laravel::test]
async fn backfill_pages_within_one_window(_app: Application) -> laravel::Result<()> {
    let server = server().await;
    let events: Vec<Event> = (0..250)
        .map(|index| sample(&format!("e-{index:03}"), 1_000.0 + index as f64))
        .collect();
    let fake = FakeEvents::new(events);
    let mock = MockServer::start().await;
    mount_events(&mock, &fake).await;

    let report = backfill::run(server.id, &client(&mock), "curte", 1_000.0, 1_250.0, 86_400.0)
        .await
        .unwrap();

    assert_eq!(report.pages, 3);
    assert_eq!(report.written, 250);
    assert_eq!(count_events(server.id).await, 250);
    assert_eq!(count_distinct_events(server.id).await, 250);
    assert_eq!(fake.served_count("e-000"), 1);

    Ok(())
}

/// The same range twice: one row per id, and the second pass converges the edited fields.
#[laravel::test]
async fn running_the_same_backfill_twice_keeps_one_row(_app: Application) -> laravel::Result<()> {
    let server = server().await;
    let mut open = sample("e-1", 100.0);
    open.end_time = None;
    let fake = FakeEvents::new(vec![open.clone(), sample("e-2", 200.0)]);
    let mock = MockServer::start().await;
    mount_events(&mock, &fake).await;
    let client = client(&mock);

    let first = backfill::run(server.id, &client, "curte", 100.0, 300.0, 86_400.0)
        .await
        .unwrap();

    assert_eq!(first.written, 2);
    assert_eq!(count_events(server.id).await, 2);

    // The in-progress event now has its `end_time` — reconciliation must converge the row, not
    // add a second one.
    let mut closed = open.clone();
    closed.end_time = Some(110.0);
    fake.replace(vec![closed, sample("e-2", 200.0)]);

    let second = backfill::run(server.id, &client, "curte", 100.0, 300.0, 86_400.0)
        .await
        .unwrap();

    assert_eq!(second.written, 2, "ON CONFLICT DO UPDATE rewrites the same rows");
    assert_eq!(count_events(server.id).await, 2, "no duplicate row");
    assert_eq!(count_distinct_events(server.id).await, 2);

    let end_time: Option<f64> = db::table("events")
        .filter(db::col("server_id").eq(server.id) & db::col("id").eq("e-1"))
        .value("end_time")
        .await
        .unwrap();

    assert_eq!(end_time, Some(110.0));

    Ok(())
}

/// A worker that cannot take the advisory lock writes nothing; the holder still can.
#[laravel::test]
async fn a_second_worker_does_not_write_while_the_lock_is_held(_app: Application) -> laravel::Result<()> {
    let server = server().await;
    let fake = FakeEvents::new(vec![sample("e-1", 900.0)]);
    let mock = MockServer::start().await;
    mount_config(&mock, &["curte"]).await;
    mount_events(&mock, &fake).await;

    let client = client(&mock);
    let health = state::Health::new();
    let mut cadence = worker::Cadence::default();

    let held = leadership::acquire(server.id)
        .await
        .unwrap()
        .expect("this test becomes the first worker");

    let skipped = worker::cycle(
        &server,
        &client,
        &mut cadence,
        &worker::Options::default(),
        &health,
        1_000,
    )
    .await
    .unwrap();

    assert_eq!(skipped.outcome, worker::Outcome::SkippedByLeader);
    assert_eq!(skipped.rows, 0);
    assert_eq!(count_events(server.id).await, 0, "the skipped cycle wrote nothing");
    assert!(fake.served_count("e-1") == 0, "the skipped cycle did not call Frigate");

    held.release().await.unwrap();

    let synced = worker::cycle(
        &server,
        &client,
        &mut cadence,
        &worker::Options::default(),
        &health,
        1_000,
    )
    .await
    .unwrap();

    assert_eq!(synced.outcome, worker::Outcome::Synced);
    assert_eq!(count_events(server.id).await, 1);
    assert_eq!(health.for_server(server.id).unwrap().last_rows, 1);

    Ok(())
}

/// One camera answering 500 must not stop the other from syncing.
#[laravel::test]
async fn a_failing_camera_does_not_block_the_others(_app: Application) -> laravel::Result<()> {
    let server = server().await;
    let fake = FakeEvents::refusing(&["garage"], vec![sample("e-1", 900.0)]);
    let mock = MockServer::start().await;
    mount_config(&mock, &["curte", "garage"]).await;
    mount_events(&mock, &fake).await;

    let health = state::Health::new();
    let mut cadence = worker::Cadence::default();

    let report = worker::cycle(
        &server,
        &client(&mock),
        &mut cadence,
        &worker::Options::default(),
        &health,
        1_000,
    )
    .await
    .unwrap();

    assert_eq!(report.outcome, worker::Outcome::Partial);
    assert_eq!(report.cameras, 2);
    assert_eq!(
        report
            .failed_cameras
            .iter()
            .map(|(camera, _)| camera.as_str())
            .collect::<Vec<_>>(),
        vec!["garage"]
    );
    assert_eq!(report.rows, 1, "the healthy camera still synced");
    assert_eq!(stored_ids(server.id).await, vec!["e-1"]);

    let sync = health.for_server(server.id).expect("the cycle was recorded");

    assert!(sync.ok, "a degraded camera is not a failed cycle");
    assert_eq!(sync.degraded_cameras, vec!["garage".to_owned()]);

    Ok(())
}

/// Frigate down: the cycle fails, the next attempt is scheduled, and the cycle before that
/// instant does not call Frigate at all.
#[laravel::test]
async fn an_unreachable_frigate_schedules_a_backoff(_app: Application) -> laravel::Result<()> {
    let server = server().await;
    let mock = MockServer::start().await;

    mount_config(&mock, &["curte"]).await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&mock)
        .await;

    let client = client(&mock);
    let health = state::Health::new();
    let mut cadence = worker::Cadence::default();

    let failed = worker::cycle(
        &server,
        &client,
        &mut cadence,
        &worker::Options::default(),
        &health,
        1_000,
    )
    .await
    .unwrap();

    assert_eq!(failed.outcome, worker::Outcome::Failed);
    assert_eq!(count_events(server.id).await, 0);

    let sync = health.for_server(server.id).expect("the failure was recorded");

    assert!(!sync.ok);
    assert_eq!(sync.consecutive_failures, 1);
    assert_eq!(sync.next_attempt_at, Some(1_015), "15 s after the failure");
    assert!(sync.last_error.is_some());

    let calls = mock.received_requests().await.unwrap().len();

    let backed_off = worker::cycle(
        &server,
        &client,
        &mut cadence,
        &worker::Options::default(),
        &health,
        1_001,
    )
    .await
    .unwrap();

    assert_eq!(backed_off.outcome, worker::Outcome::BackingOff);
    assert_eq!(backed_off.rows, 0);
    assert_eq!(
        mock.received_requests().await.unwrap().len(),
        calls,
        "a backed-off cycle must not call Frigate"
    );

    // Once the backoff expires the worker tries again, and the failure count keeps doubling.
    let retried = worker::cycle(
        &server,
        &client,
        &mut cadence,
        &worker::Options::default(),
        &health,
        1_015,
    )
    .await
    .unwrap();

    assert_eq!(retried.outcome, worker::Outcome::Failed);

    let sync = health.for_server(server.id).unwrap();

    assert_eq!(sync.consecutive_failures, 2);
    assert_eq!(sync.next_attempt_at, Some(1_045), "the wait doubles to 30 s");

    Ok(())
}

#[laravel::test]
async fn health_reports_the_app_and_an_empty_sync_state(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    app.get("/api/health")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({
            "app": { "ok": true, "env": "testing" },
            "sync": { "servers": [] },
        }));
}
