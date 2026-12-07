//! `GET /api/events`: filter-to-SQL mapping, stable offset pagination, the validation envelope,
//! conditional caching, and the read budget on a 10k-row fixture — all against the real PostgreSQL
//! read model.

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use app::frigate::{Event as FrigateEvent, EventData};
use app::models::FrigateServer;
use app::models::User;
use app::models::event::{self, Filters};
use laravel::db;
use laravel::db::sqlx::{AssertSqlSafe, Postgres, Row};
use laravel::model::create;
use laravel::testing::prelude::*;
use laravel::time::ToSpan;
use serde_json::{Value, json};

async fn server() -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .unwrap()
}

fn sample(id: &str, camera: &str, label: &str, start_time: f64) -> FrigateEvent {
    FrigateEvent {
        id: id.to_owned(),
        camera: camera.to_owned(),
        label: label.to_owned(),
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

async fn seed(server_id: u64, events: &[FrigateEvent]) {
    for chunk in events.chunks(500) {
        event::upsert(server_id, chunk).await.unwrap();
    }
}

fn ids(body: &Value) -> Vec<String> {
    body["items"]
        .as_array()
        .expect("items array")
        .iter()
        .map(|item| item["id"].as_str().expect("string id").to_owned())
        .collect()
}

/// Four events that differ in every filterable dimension except the camera pair they share.
async fn feed_fixture() -> FrigateServer {
    let server = server().await;

    let mut person = sample("e1", "front", "person", 100.0);
    person.sub_label = Some("alice".to_owned());
    person.zones = vec!["driveway".to_owned()];
    person.top_score = Some(0.9);
    person.data = Some(EventData {
        description: Some("a delivery van".to_owned()),
        ..EventData::default()
    });

    let mut car = sample("e2", "front", "car", 200.0);
    car.end_time = Some(200.5);
    car.top_score = Some(0.4);
    car.has_clip = false;

    let mut open = sample("e3", "back", "person", 300.0);
    open.end_time = None;
    open.top_score = Some(0.7);
    open.has_clip = false;

    let mut dog = sample("e4", "back", "dog", 400.0);
    dog.end_time = Some(405.0);
    dog.top_score = Some(0.1);

    seed(server.id, &[person, car, open, dog]).await;

    server
}

#[laravel::test]
async fn events_api_maps_each_filter_to_a_predicate(_app: Application) {
    let filters = Filters {
        cameras: vec!["front".to_owned()],
        labels: vec!["person".to_owned()],
        sub_labels: vec!["alice".to_owned()],
        zones: vec!["driveway".to_owned()],
        after: Some(100.0),
        before: Some(200.0),
        min_score: Some(0.2),
        max_score: Some(0.9),
        min_length: Some(3.0),
        max_length: Some(30.0),
        has_clip: Some(true),
        in_progress: Some(true),
        q: Some("delivery van".to_owned()),
        recognized_license_plates: vec!["B123XYZ".to_owned()],
        sort: event::Sort::DateAsc,
        limit: 10,
        offset: 40,
    };

    let sql = event::feed_query(&filters, 7)
        .limit(filters.limit + 1)
        .offset(filters.offset)
        .to_sql()
        .unwrap();
    let sql = sql.text().to_owned();

    for fragment in [
        r#""server_id" = $1"#,
        r#""camera" in ($2)"#,
        r#""label" in ($3)"#,
        r#""sub_label" in ($4)"#,
        "zones @> jsonb_build_array($5)",
        "(data ? 'recognized_license_plate')",
        "(data->>'recognized_license_plate' = $6)",
        r#""start_time" > $7"#,
        r#""start_time" < $8"#,
        r#""top_score" >= $9"#,
        r#""top_score" <= $10"#,
        r#""end_time" - "start_time" >= $11"#,
        r#""end_time" - "start_time" <= $12"#,
        r#""has_clip" = $13"#,
        r#""end_time" is null"#,
        "search @@ websearch_to_tsquery('simple', frigate_unaccent($14))",
        r#"order by "start_time" asc, "id" asc"#,
        "limit 11 offset 40",
    ] {
        assert!(sql.contains(fragment), "missing {fragment:?} in:\n{sql}");
    }
}

#[laravel::test]
async fn events_api_filters_narrow_the_feed(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    feed_fixture().await;

    for (query, expected) in [
        ("?cameras=front", vec!["e2", "e1"]),
        ("?labels=person", vec!["e3", "e1"]),
        ("?sub_labels=alice", vec!["e1"]),
        ("?zones=driveway", vec!["e1"]),
        ("?after=150&before=350", vec!["e3", "e2"]),
        ("?min_score=0.5", vec!["e3", "e1"]),
        ("?max_score=0.2", vec!["e4"]),
        ("?min_length=5", vec!["e4", "e1"]),
        ("?max_length=1", vec!["e2"]),
        ("?has_clip=0", vec!["e3", "e2"]),
        ("?in_progress=1", vec!["e3"]),
        ("?q=delivery", vec!["e1"]),
        ("?sort=date_asc", vec!["e1", "e2", "e3", "e4"]),
        ("?sort=score_desc", vec!["e1", "e3", "e2", "e4"]),
        ("?sort=score_asc", vec!["e4", "e2", "e3", "e1"]),
        ("?cameras=front&labels=person", vec!["e1"]),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();

        assert_eq!(ids(&response.json()), expected, "query {query}");
    }
}

#[laravel::test]
async fn events_api_pages_through_timestamp_ties_without_gaps(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    let events: Vec<_> = (0..25)
        .map(|index| sample(&format!("e{index:03}"), "front", "person", 1_000.0))
        .collect();
    seed(server.id, &events).await;

    let mut seen = Vec::new();
    let mut offset = 0;
    let mut pages = 0;
    let mut total = None;

    loop {
        let response = app
            .get(format!("/api/events?limit=10&offset={offset}"))
            .acting_as(&user)
            .await;
        response.assert_ok();

        let body = response.json();
        seen.extend(ids(&body));
        pages += 1;
        total = total.or(Some(body["total"].as_i64().unwrap()));

        match body["nextOffset"].as_u64() {
            Some(next) => {
                assert_eq!(next, offset + 10);
                offset = next;
            }
            None => break,
        }
    }

    assert_eq!(pages, 3);
    assert_eq!(total, Some(25));

    let unique: BTreeSet<_> = seen.iter().cloned().collect();
    assert_eq!(unique.len(), 25, "a page repeated or skipped a row: {seen:?}");

    let expected: Vec<String> = (0..25).rev().map(|index| format!("e{index:03}")).collect();
    assert_eq!(seen, expected, "the id tiebreaker must keep one order across pages");
}

#[laravel::test]
async fn events_api_returns_epoch_numbers_and_the_documented_shape(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    let mut open = sample("a", "front", "person", 10.5);
    open.end_time = None;
    seed(server.id, &[open]).await;

    let response = app.get("/api/events").acting_as(&user).await;
    response.assert_ok();

    response.assert_json(json!({
        "items": [{
            "id": "a",
            "camera": "front",
            "label": "person",
            "start_time": 10.5,
            "end_time": null,
            "has_clip": true,
            "has_snapshot": true,
        }],
        "nextOffset": null,
        "total": 1,
    }));

    assert_eq!(response.json()["items"][0]["start_time"], json!(10.5));
}

#[laravel::test]
async fn events_api_returns_an_empty_page_without_a_server_or_rows(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    app.get("/api/events")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({ "items": [], "nextOffset": null, "total": 0 }));

    server().await;

    app.get("/api/events?labels=person")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({ "items": [], "nextOffset": null, "total": 0 }));
}

#[laravel::test]
async fn events_api_rejects_invalid_parameters(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    server().await;

    for (query, field) in [
        ("?limit=0", "limit"),
        ("?limit=201", "limit"),
        ("?limit=abc", "limit"),
        ("?offset=-1", "offset"),
        ("?sort=bogus", "sort"),
        ("?min_score=1.5", "min_score"),
        ("?max_score=-0.1", "max_score"),
        ("?min_length=-1", "min_length"),
        ("?after=200&before=100", "after"),
        ("?min_score=0.9&max_score=0.1", "min_score"),
        ("?has_clip=maybe", "has_clip"),
        ("?in_progress=2", "in_progress"),
        ("?camera=front", "camera"),
        ("?label=person", "label"),
        ("?zone=driveway", "zone"),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_unprocessable();

        let body = response.json();
        assert_eq!(body["error"]["code"], json!("invalid_query"), "query {query}");
        assert!(body["error"]["message"].is_string(), "query {query}");

        let details = &body["error"]["details"][field];
        assert!(
            details.as_array().is_some_and(|messages| !messages.is_empty()),
            "no `{field}` detail for {query}: {body}"
        );
    }
}

#[laravel::test]
async fn events_api_reads_repeated_and_comma_separated_arrays(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    seed(
        server.id,
        &[
            sample("a", "front", "person", 10.0),
            sample("b", "back", "person", 20.0),
            sample("c", "side", "person", 30.0),
        ],
    )
    .await;

    for query in [
        "?cameras=front,back",
        "?cameras=front&cameras=back",
        "?cameras[]=front&cameras[]=back",
        "?cameras%5B%5D=front&cameras%5B%5D=back",
        "?cameras=%20front%20,%20back%20",
        "?cameras=front,back&labels=person",
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();

        assert_eq!(ids(&response.json()), vec!["b", "a"], "query {query}");
    }
}

#[laravel::test]
async fn events_api_revalidates_with_a_matching_etag(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    seed(
        server.id,
        &[
            sample("a", "front", "person", 10.0),
            sample("b", "front", "person", 20.0),
        ],
    )
    .await;

    let first = app.get("/api/events?limit=1").acting_as(&user).await;
    first.assert_ok();

    let etag = first.header("etag").expect("an etag header").to_owned();
    assert!(etag.starts_with('"') && etag.ends_with('"'), "etag {etag}");

    let revalidated = app
        .get("/api/events?limit=1")
        .acting_as(&user)
        .header("if-none-match", &etag)
        .await;
    revalidated.assert_status(304);
    assert_eq!(revalidated.header("etag"), Some(etag.as_str()));
    assert!(revalidated.text().is_empty(), "a 304 has no body");

    app.get("/api/events?limit=1")
        .acting_as(&user)
        .header("if-none-match", "\"another-tag\"")
        .await
        .assert_ok();

    app.get("/api/events?limit=1")
        .acting_as(&user)
        .header("if-none-match", "*")
        .await
        .assert_status(304);

    let other_page = app.get("/api/events?limit=1&offset=1").acting_as(&user).await;
    other_page.assert_ok();
    assert_ne!(other_page.header("etag"), Some(etag.as_str()));

    app.travel(1.second());
    let mut changed = sample("a", "front", "person", 10.0);
    changed.end_time = Some(99.0);
    event::upsert(server.id, &[changed]).await.unwrap();

    app.get("/api/events?limit=1")
        .acting_as(&user)
        .header("if-none-match", &etag)
        .await
        .assert_ok();
}

#[laravel::test]
async fn events_api_stays_within_budget_on_ten_thousand_events(_app: Application) {
    let server = server().await;
    let cameras = ["front", "back", "side", "gate"];
    let labels = ["person", "car", "dog"];

    let events: Vec<_> = (0..10_000)
        .map(|index| {
            let mut event = sample(
                &format!("perf{index:05}"),
                cameras[index % cameras.len()],
                labels[index % labels.len()],
                1_700_000_000.0 + index as f64,
            );
            event.top_score = Some((index % 100) as f64 / 100.0);
            event
        })
        .collect();
    seed(server.id, &events).await;

    let filters = Filters {
        cameras: vec!["front".to_owned()],
        labels: vec!["person".to_owned()],
        limit: 100,
        ..Filters::default()
    };

    let state = event::feed_state(&filters).await.unwrap();
    assert_eq!(state.total, 834);
    assert!(event::feed(&filters, state.server_id).await.unwrap().items.len() == 100);

    let mut durations = Vec::with_capacity(100);
    for _ in 0..100 {
        let started = Instant::now();
        let state = event::feed_state(&filters).await.unwrap();
        let feed = event::feed(&filters, state.server_id).await.unwrap();
        durations.push(started.elapsed());

        assert_eq!(feed.items.len(), 100);
    }

    durations.sort();
    let p95 = durations[(durations.len() * 95).div_ceil(100) - 1];
    println!("feed p95 over 100 requests: {p95:?}");
    assert!(
        p95 < Duration::from_millis(250),
        "p95 of 100 filtered requests was {p95:?}"
    );

    let server_id = state.server_id.expect("an active server");
    for (name, filters) in [
        (
            "cameras",
            Filters {
                cameras: vec!["front".to_owned()],
                limit: 100,
                ..Filters::default()
            },
        ),
        (
            "labels",
            Filters {
                labels: vec!["person".to_owned()],
                limit: 100,
                ..Filters::default()
            },
        ),
    ] {
        let plan = explain(&filters, server_id).await;

        assert!(
            !plan.contains("Seq Scan"),
            "the {name} filter falls back to a sequential scan:\n{plan}"
        );
        assert!(
            plan.contains("Index Scan") || plan.contains("Bitmap Index Scan"),
            "the {name} filter uses no index:\n{plan}"
        );
    }
}

/// `EXPLAIN` the exact SQL the feed runs, with its bindings inlined so PostgreSQL plans it as the
/// request would plan a custom plan.
async fn explain(filters: &Filters, server_id: u64) -> String {
    let sql = event::feed_query(filters, server_id)
        .limit(filters.limit + 1)
        .offset(filters.offset)
        .to_sql()
        .unwrap();
    let statement = format!("EXPLAIN (COSTS OFF) {}", inline(sql.text(), sql.bindings()));

    let connection = db::default_connection_for::<Postgres>().unwrap();
    let rows = connection.query(AssertSqlSafe(statement)).select().await.unwrap();

    rows.iter()
        .map(|row| row.try_get::<String, _>("QUERY PLAN").unwrap())
        .collect::<Vec<_>>()
        .join("\n")
}

fn inline(text: &str, bindings: &[db::Value<'_>]) -> String {
    let mut inlined = String::with_capacity(text.len());
    let mut rest = text;

    while let Some(position) = rest.find('$') {
        inlined.push_str(&rest[..position]);

        let candidate = &rest[position + 1..];
        let digits = candidate.chars().take_while(char::is_ascii_digit).count();

        if digits == 0 {
            inlined.push('$');
            rest = candidate;
            continue;
        }

        let placeholder: usize = candidate[..digits].parse().unwrap();
        inlined.push_str(&literal(&bindings[placeholder - 1]));
        rest = &candidate[digits..];
    }

    inlined.push_str(rest);
    inlined
}

fn literal(value: &db::Value<'_>) -> String {
    match value {
        db::Value::Text(Some(text)) => format!("'{}'", text.replace('\'', "''")),
        db::Value::Double(Some(value)) => value.to_string(),
        db::Value::Integer(Some(value)) => value.to_string(),
        db::Value::BigInteger(Some(value)) => value.to_string(),
        db::Value::UnsignedInteger(Some(value)) => value.to_string(),
        db::Value::Boolean(Some(value)) => value.to_string(),
        other => panic!("the plan test can't inline {other:?}"),
    }
}
