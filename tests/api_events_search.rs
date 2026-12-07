//! The local search and the zone/plate filters of `GET /api/events`: full-text first, a trigram
//! rescue when that misses, diacritic-insensitive matching, JSONB zone OR, plate filters that stay
//! on their indexes, and the 10k-row read budget — all against the real PostgreSQL read model.

use std::time::{Duration, Instant};

use app::frigate::{Event as FrigateEvent, EventData};
use app::models::FrigateServer;
use app::models::User;
use app::models::event::{self, Filters, Search};
use laravel::db;
use laravel::db::sqlx::{AssertSqlSafe, Postgres, Row};
use laravel::model::create;
use laravel::testing::prelude::*;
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

fn described(id: &str, start_time: f64, description: &str) -> FrigateEvent {
    let mut event = sample(id, "front", "person", start_time);
    event.data = Some(EventData {
        description: Some(description.to_owned()),
        ..EventData::default()
    });
    event
}

fn plated(id: &str, start_time: f64, plate: &str) -> FrigateEvent {
    let mut event = sample(id, "front", "car", start_time);
    event.data = Some(EventData {
        recognized_license_plate: Some(plate.to_owned()),
        ..EventData::default()
    });
    event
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

#[laravel::test]
async fn events_search_matches_description_label_and_plate(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    let mut dog = described("c", 30.0, "a small dog running");
    dog.label = "dog".to_owned();
    seed(
        server.id,
        &[
            described("a", 10.0, "a delivery van in the driveway"),
            plated("b", 20.0, "B123XYZ"),
            dog,
        ],
    )
    .await;

    for (query, expected) in [
        ("?q=delivery", vec!["a"]),
        ("?q=B123XYZ", vec!["b"]),
        ("?q=person", vec!["a"]),
        ("?q=van", vec!["a"]),
        ("?q=van%20driveway", vec!["a"]),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();
        assert_eq!(ids(&response.json()), expected, "query {query}");
    }
}

#[laravel::test]
async fn events_search_ignores_diacritics_in_both_directions(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    seed(
        server.id,
        &[
            described("a", 10.0, "o cățea în curte"),
            described("b", 20.0, "un om cu palarie"),
        ],
    )
    .await;

    for (query, expected) in [
        ("?q=catea", vec!["a"]),
        ("?q=c%C4%83%C8%9Bea", vec!["a"]),
        ("?q=palarie", vec!["b"]),
        ("?q=p%C4%83l%C4%83rie", vec!["b"]),
        ("?q=curte", vec!["a"]),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();
        assert_eq!(ids(&response.json()), expected, "query {query}");
    }
}

#[laravel::test]
async fn events_search_falls_back_to_fuzzy_matching_for_a_typo(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    let mut van = described("b", 20.0, "a delivery van");
    van.label = "car".to_owned();
    seed(server.id, &[described("a", 10.0, "person walking in the yard"), van]).await;

    let exact = app.get("/api/events?q=person").acting_as(&user).await;
    exact.assert_ok();
    assert_eq!(ids(&exact.json()), vec!["a"]);

    let typo = app.get("/api/events?q=persn").acting_as(&user).await;
    typo.assert_ok();
    assert_eq!(ids(&typo.json()), vec!["a"], "a one-letter typo must reach its event");

    // `total` feeds the ETag, so it has to describe the trigram pass, not the empty full-text one.
    assert_eq!(typo.json()["total"], json!(1));

    app.get("/api/events?q=persnxx")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({ "items": [], "nextOffset": null, "total": 0 }));
}

#[laravel::test]
async fn events_zones_filter_matches_any_of_the_requested_zones(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    let mut driveway = sample("a", "front", "person", 10.0);
    driveway.zones = vec!["driveway".to_owned()];
    let mut yard_and_street = sample("b", "front", "car", 20.0);
    yard_and_street.zones = vec!["yard".to_owned(), "street".to_owned()];
    let mut garage = sample("c", "back", "dog", 30.0);
    garage.zones = vec!["garage".to_owned()];

    seed(server.id, &[driveway, yard_and_street, garage]).await;

    for (query, expected) in [
        ("?zones=driveway&zones=yard", vec!["b", "a"]),
        ("?zones=garage,driveway", vec!["c", "a"]),
        ("?zones=street", vec!["b"]),
        ("?zones=driveway", vec!["a"]),
        ("", vec!["c", "b", "a"]),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();
        assert_eq!(ids(&response.json()), expected, "query {query:?}");
    }
}

#[laravel::test]
async fn events_plate_filter_is_exact_unless_it_looks_like_a_pattern(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    seed(
        server.id,
        &[
            plated("a", 10.0, "B123XYZ"),
            plated("b", 20.0, "B123XYQ"),
            plated("c", 30.0, "CJ99ABC"),
            plated("d", 40.0, "B-123-ABC"),
        ],
    )
    .await;

    for (query, expected) in [
        ("?recognized_license_plate=B123XYZ", vec!["a"]),
        ("?recognized_license_plate=B123XYZ,CJ99ABC", vec!["c", "a"]),
        ("?recognized_license_plate=%5EB123", vec!["b", "a"]),
        ("?recognized_license_plate=B1.3", vec!["b", "a"]),
        ("?recognized_license_plate=B-123-ABC", vec!["d"]),
        ("?recognized_license_plate=B123", vec![]),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();
        assert_eq!(ids(&response.json()), expected, "query {query}");
    }
}

#[laravel::test]
async fn events_search_and_plate_treat_sql_as_literal_text(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;
    seed(server.id, &[plated("a", 10.0, "B123XYZ")]).await;

    let injection = "%27%3B%20drop%20table%20events%3B--";
    for query in [
        format!("?recognized_license_plate={injection}"),
        format!("?q={injection}"),
    ] {
        let response = app.get(format!("/api/events{query}")).acting_as(&user).await;
        response.assert_ok();
        response.assert_json(json!({ "items": [], "nextOffset": null, "total": 0 }));
    }

    app.get("/api/events")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({ "total": 1 }));
}

#[laravel::test]
async fn events_search_composes_with_the_other_filters_and_pages(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    let server = server().await;

    let events: Vec<_> = (0..6)
        .map(|index| {
            let mut event = described(&format!("e{index}"), 100.0 + index as f64, "a delivery van at the gate");
            event.camera = if index % 2 == 0 { "front" } else { "back" }.to_owned();
            event.has_clip = index < 4;
            event
        })
        .collect();
    seed(server.id, &events).await;

    let filters = Filters {
        q: Some("delivery".to_owned()),
        cameras: vec!["front".to_owned()],
        has_clip: Some(true),
        limit: 2,
        ..Filters::default()
    };
    let state = event::feed_state(&filters).await.unwrap();
    assert_eq!(state.total, 2, "front, has_clip and the search must intersect");

    let response = app
        .get("/api/events?q=delivery&cameras=front&has_clip=1&limit=1")
        .acting_as(&user)
        .await;
    response.assert_ok();

    let body = response.json();
    assert_eq!(body["total"], json!(2));
    assert_eq!(ids(&body), vec!["e2"]);
    assert_eq!(body["nextOffset"], json!(1));

    let next = app
        .get("/api/events?q=delivery&cameras=front&has_clip=1&limit=1&offset=1")
        .acting_as(&user)
        .await;
    next.assert_ok();
    assert_eq!(ids(&next.json()), vec!["e0"]);
    assert_eq!(next.json()["nextOffset"], json!(null));
}

#[laravel::test]
async fn events_search_query_uses_the_full_text_or_trigram_predicate(_app: Application) {
    let filters = Filters {
        q: Some("persn".to_owned()),
        ..Filters::default()
    };

    let full_text = event::feed_query(&filters, 7).to_sql().unwrap();
    let full_text = full_text.text();
    assert!(
        full_text.contains("search @@ websearch_to_tsquery('simple', frigate_unaccent($2))"),
        "unexpected full-text predicate: {full_text}"
    );

    let trigram = event::feed_query_with(&filters, 7, Search::Trigram).to_sql().unwrap();
    let trigram = trigram.text();
    assert!(
        trigram.contains("search_text %> lower(frigate_unaccent($2))"),
        "unexpected trigram predicate: {trigram}"
    );

    let pattern = Filters {
        recognized_license_plates: vec!["^B1".to_owned()],
        ..Filters::default()
    };
    let pattern = event::feed_query(&pattern, 7).to_sql().unwrap();
    assert!(
        pattern.text().contains("data->>'recognized_license_plate' ~ $2"),
        "unexpected regex plate predicate: {}",
        pattern.text()
    );

    let exact = Filters {
        recognized_license_plates: vec!["B123XYZ".to_owned()],
        ..Filters::default()
    };
    let exact = event::feed_query(&exact, 7).to_sql().unwrap();
    assert!(
        exact.text().contains("(data ? 'recognized_license_plate')"),
        "the exact plate must keep the partial index's key check: {}",
        exact.text()
    );
}

#[laravel::test]
async fn events_search_stays_indexed_and_within_budget_on_ten_thousand_events(_app: Application) {
    let server = server().await;
    let cameras = ["front", "back", "side", "gate"];
    let labels = ["person", "car", "dog"];

    let mut events: Vec<_> = (0..10_000)
        .map(|index| {
            let mut event = sample(
                &format!("perf{index:05}"),
                cameras[index % cameras.len()],
                labels[index % labels.len()],
                1_700_000_000.0 + index as f64,
            );
            let description = if index == 9_999 {
                "a rare zebracorn alpha"
            } else {
                "a delivery van in the driveway"
            };
            event.data = Some(EventData {
                description: Some(description.to_owned()),
                recognized_license_plate: Some(format!("P{index:06}")),
                ..EventData::default()
            });
            event
        })
        .collect();

    // A second row with the misspelled token's neighbour keeps the typo test honest.
    let mut neighbour = sample("neighbour", "front", "person", 1_800_000_000.0);
    neighbour.data = Some(EventData {
        description: Some("a rare zebracorn beta".to_owned()),
        ..EventData::default()
    });
    events.push(neighbour);

    seed(server.id, &events).await;

    // Autovacuum would fold GIN pending lists into the main index; until it does, the planner
    // prices a GIN scan on the pending list and picks a sequential scan on a table this small.
    for index in ["events_search_gin", "events_search_text_trgm_gin"] {
        db::query!("SELECT gin_clean_pending_list({index}::regclass)")
            .scalar::<i64>()
            .await
            .unwrap();
    }
    db::query!("analyze events").statement().await.unwrap();

    let server_id = server.id;

    let full_text = Filters {
        q: Some("zebracorn".to_owned()),
        limit: 100,
        ..Filters::default()
    };
    let plan = explain(&full_text, server_id, Search::FullText).await;
    println!("full-text EXPLAIN (costs off):\n{plan}");
    assert!(
        plan.contains("events_search_gin"),
        "the full-text pass must use the GIN index:\n{plan}"
    );
    assert!(!plan.contains("Seq Scan"), "full-text fell back to a scan:\n{plan}");

    let typo = Filters {
        q: Some("zebracorm".to_owned()),
        limit: 100,
        ..Filters::default()
    };
    let plan = explain(&typo, server_id, Search::Trigram).await;
    println!("trigram EXPLAIN:\n{plan}");
    assert!(
        plan.contains("events_search_text_trgm_gin"),
        "the trigram pass must use its GIN index:\n{plan}"
    );
    assert!(!plan.contains("Seq Scan"), "trigram fell back to a scan:\n{plan}");

    let plate = Filters {
        recognized_license_plates: vec!["P009999".to_owned()],
        limit: 100,
        ..Filters::default()
    };
    let plan = explain(&plate, server_id, Search::FullText).await;
    println!("plate EXPLAIN:\n{plan}");
    assert!(
        plan.contains("events_recognized_license_plate_index"),
        "an exact plate must use its partial index:\n{plan}"
    );

    let mut durations = Vec::with_capacity(40);
    for _ in 0..40 {
        let started = Instant::now();
        let state = event::feed_state(&full_text).await.unwrap();
        assert_eq!(state.total, 2);
        let feed = event::feed(&full_text, state.server_id).await.unwrap();
        assert_eq!(feed.items.len(), 2);
        durations.push(started.elapsed());
    }
    durations.sort();
    let common_p95 = p95(&durations);
    println!("full-text p95 over 40 requests: {common_p95:?}");

    let mut typo_durations = Vec::with_capacity(20);
    for _ in 0..20 {
        let started = Instant::now();
        let state = event::feed_state(&typo).await.unwrap();
        assert_eq!(state.total, 2, "the typo must reach both zebracorn rows");
        let feed = event::feed(&typo, state.server_id).await.unwrap();
        assert_eq!(feed.items.len(), 2);
        typo_durations.push(started.elapsed());
    }
    typo_durations.sort();
    let typo_p95 = p95(&typo_durations);
    println!("trigram p95 over 20 requests: {typo_p95:?}");

    assert!(
        common_p95 < Duration::from_millis(250),
        "full-text p95 was {common_p95:?}"
    );
    assert!(typo_p95 < Duration::from_millis(250), "trigram p95 was {typo_p95:?}");
}

fn p95(durations: &[Duration]) -> Duration {
    durations[(durations.len() * 95).div_ceil(100) - 1]
}

/// `EXPLAIN` the exact SQL the feed runs, with its bindings inlined so PostgreSQL plans it as the
/// request would plan a custom plan.
async fn explain(filters: &Filters, server_id: u64, search: Search) -> String {
    let sql = event::feed_query_with(filters, server_id, search)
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
