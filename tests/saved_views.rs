//! Saved views: creating, listing, renaming and deleting one user's saved filters, the exact URL
//! filter object they store, the duplicate-name rule and the ownership boundary.
//!
//! Frigate is never called; the events a delete must leave alone are seeded from the captured
//! fixture, exactly as the sync would store them.

use app::frigate::{Event as FrigateEvent, EventList};
use app::models::{FrigateServer, User, event};
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::{Value, json};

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

async fn save(app: &Application, user: &User, body: Value) -> Value {
    app.post("/api/saved-views")
        .acting_as(user)
        .json(body)
        .await
        .assert_created()
        .json()
}

#[laravel::test]
async fn a_view_stores_the_url_filters_and_the_feed_parses_them_back(app: Application) {
    let user = user().await;

    let created = save(
        &app,
        &user,
        json!({
            "name": "Night people",
            "filters": {
                "cameras": ["curte"],
                "labels": ["person"],
                "after": 1_700_000_000,
                "min_score": 0.5,
                "has_clip": true,
                "q": "gate",
                "sort": "date_asc"
            }
        }),
    )
    .await;

    let id = created["view"]["id"].as_u64().expect("the stored id");

    assert_eq!(created["view"]["name"], json!("Night people"));
    assert_eq!(
        created["view"]["filters"],
        json!({
            "cameras": ["curte"],
            "labels": ["person"],
            "after": 1_700_000_000.0,
            "min_score": 0.5,
            "has_clip": true,
            "q": "gate",
            "sort": "date_asc"
        }),
        "the stored object is the URL vocabulary with its real JSON types"
    );

    let query = created["view"]["query"]
        .as_str()
        .expect("the query the dropdown applies");
    assert_eq!(
        query,
        "cameras=curte&labels=person&after=1700000000&min_score=0.5&has_clip=1&q=gate&sort=date_asc"
    );

    app.assert_database_has(
        "saved_views",
        json!({
            "id": id,
            "user_id": user.id,
            "name": "Night people",
            "filters": {
                "cameras": ["curte"],
                "labels": ["person"],
                "after": 1_700_000_000.0,
                "min_score": 0.5,
                "has_clip": true,
                "q": "gate",
                "sort": "date_asc"
            }
        }),
    )
    .await;

    // The rebuilt URL is read by the same parser that would read the original link.
    app.get(format!("/events?{query}"))
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Events/Index")
        .equals("filters.cameras.0", "curte")
        .equals("filters.labels.0", "person")
        .equals("filters.after", 1_700_000_000.0)
        .equals("filters.minScore", 0.5)
        .equals("filters.hasClip", true)
        .equals("filters.q", "gate")
        .equals("filters.sort", "date_asc")
        .has_count("savedViews", 1)
        .equals("savedViews.0.name", "Night people")
        .equals("savedViews.0.query", query)
        .has("csrfToken")
        .etc();

    app.get("/api/saved-views")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({ "views": [created["view"].clone()] }));
}

#[laravel::test]
async fn a_view_of_all_events_stores_no_parameters(app: Application) {
    let user = user().await;

    let created = save(&app, &user, json!({ "name": "Everything" })).await;

    assert_eq!(created["view"]["filters"], json!({}));
    assert_eq!(created["view"]["query"], json!(""));

    app.get("/events")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Events/Index")
        .has_count("savedViews", 1)
        .equals("savedViews.0.name", "Everything")
        .equals("savedViews.0.query", "")
        .etc();
}

#[laravel::test]
async fn a_duplicate_name_is_rejected_before_anything_is_stored(app: Application) {
    let author = user().await;

    save(
        &app,
        &author,
        json!({ "name": "Driveway", "filters": { "zones": ["driveway"] } }),
    )
    .await;

    app.post("/api/saved-views")
        .acting_as(&author)
        .json(json!({ "name": "Driveway", "filters": { "cameras": ["curte"] } }))
        .await
        .assert_unprocessable()
        .assert_invalid(&["name"]);

    app.assert_database_count("saved_views", 1).await;

    let other = user().await;

    app.post("/api/saved-views")
        .acting_as(&other)
        .json(json!({ "name": "Driveway" }))
        .await
        .assert_created();

    app.assert_database_count("saved_views", 2).await;
}

#[laravel::test]
async fn another_users_view_is_not_listed_or_writable(app: Application) {
    let owner = user().await;
    let stranger = user().await;
    let created = save(
        &app,
        &owner,
        json!({ "name": "Night people", "filters": { "cameras": ["curte"] } }),
    )
    .await;
    let id = created["view"]["id"].as_u64().expect("the stored id");

    app.get("/api/saved-views")
        .acting_as(&stranger)
        .await
        .assert_ok()
        .assert_json(json!({ "views": [] }));

    app.get("/events")
        .acting_as(&stranger)
        .await
        .assert_ok()
        .assert_inertia()
        .has_count("savedViews", 0)
        .etc();

    app.put(format!("/api/saved-views/{id}"))
        .acting_as(&stranger)
        .json(json!({ "name": "Stolen" }))
        .await
        .assert_not_found();

    app.delete(format!("/api/saved-views/{id}"))
        .acting_as(&stranger)
        .await
        .assert_not_found();

    app.assert_database_count("saved_views", 1).await;
    app.assert_database_has(
        "saved_views",
        json!({ "id": id, "user_id": owner.id, "name": "Night people" }),
    )
    .await;

    app.put(format!("/api/saved-views/{id}"))
        .acting_as(&owner)
        .json(json!({ "name": "Owners view" }))
        .await
        .assert_ok()
        .assert_json(json!({ "view": { "id": id, "name": "Owners view" } }));
}

#[laravel::test]
async fn a_view_is_renamed_and_its_filters_replaced_independently(app: Application) {
    let user = user().await;
    let created = save(
        &app,
        &user,
        json!({ "name": "Driveway", "filters": { "zones": ["driveway"] } }),
    )
    .await;
    let id = created["view"]["id"].as_u64().expect("the stored id");
    let query = created["view"]["query"].as_str().expect("the query").to_owned();

    let renamed = app
        .put(format!("/api/saved-views/{id}"))
        .acting_as(&user)
        .json(json!({ "name": "Gate" }))
        .await
        .assert_ok()
        .json();

    assert_eq!(renamed["view"]["name"], json!("Gate"));
    assert_eq!(renamed["view"]["query"], json!(query), "a rename keeps the filters");

    let replaced = app
        .put(format!("/api/saved-views/{id}"))
        .acting_as(&user)
        .json(json!({ "filters": { "cameras": ["curte"], "in_progress": false } }))
        .await
        .assert_ok()
        .json();

    assert_eq!(replaced["view"]["name"], json!("Gate"));
    assert_eq!(replaced["view"]["query"], json!("cameras=curte&in_progress=0"));

    let cleared = app
        .put(format!("/api/saved-views/{id}"))
        .acting_as(&user)
        .json(json!({ "filters": {} }))
        .await
        .assert_ok()
        .json();

    assert_eq!(cleared["view"]["filters"], json!({}));
    assert_eq!(cleared["view"]["query"], json!(""));

    save(&app, &user, json!({ "name": "Everything" })).await;

    app.put(format!("/api/saved-views/{id}"))
        .acting_as(&user)
        .json(json!({ "name": "Everything" }))
        .await
        .assert_unprocessable()
        .assert_invalid(&["name"]);
}

#[laravel::test]
async fn invalid_filters_are_rejected_with_the_app_envelope(app: Application) {
    let user = user().await;

    let cases = [
        (json!({ "min_score": 5 }), "filters.min_score"),
        (json!({ "after": 2, "before": 1 }), "filters.after"),
        (json!({ "sort": "sideways" }), "filters.sort"),
        (json!({ "has_clip": "maybe" }), "filters.has_clip"),
        (json!({ "cameras": { "curte": true } }), "filters"),
        (json!({ "bogus": "1" }), "filters"),
    ];

    for (filters, field) in cases {
        app.post("/api/saved-views")
            .acting_as(&user)
            .json(json!({ "name": "Broken", "filters": filters }))
            .await
            .assert_unprocessable()
            .assert_invalid(&[field]);
    }

    app.assert_database_count("saved_views", 0).await;
}

#[laravel::test]
async fn deleting_a_view_never_touches_the_events(app: Application) {
    let (_, ids) = seed(3).await;
    let user = user().await;
    let created = save(
        &app,
        &user,
        json!({ "name": "Driveway", "filters": { "cameras": ["curte"] } }),
    )
    .await;
    let id = created["view"]["id"].as_u64().expect("the stored id");

    app.delete(format!("/api/saved-views/{id}"))
        .acting_as(&user)
        .await
        .assert_no_content();

    app.assert_database_count("saved_views", 0).await;
    app.assert_database_count("events", ids.len() as u64).await;

    app.get("/events")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Events/Index")
        .has_count("firstPage.items", ids.len())
        .has_count("savedViews", 0)
        .etc();
}

#[laravel::test]
async fn saved_views_need_a_session(app: Application) {
    app.post("/api/saved-views")
        .json(json!({ "name": "Guest" }))
        .await
        .assert_unauthorized();

    app.get("/api/saved-views").await.assert_redirect_to("/login");
    app.get("/events").await.assert_redirect_to("/login");

    app.assert_database_count("saved_views", 0).await;
}
