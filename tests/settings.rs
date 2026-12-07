//! The settings screen: the servers/cameras/sync props, the write-only Frigate password, the
//! camera choices, the metadata retention, and the `/api/version` connection test.
//!
//! Frigate itself is a `wiremock` server where a test needs one; everything else is the local
//! PostgreSQL the test runner provides.

use app::models::{Camera, FrigateServer, User};
use laravel::db::values;
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::json;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const VERSION_PATH: &str = "/api/version";
const LOGIN_PATH: &str = "/api/login";

async fn user() -> User {
    User::factory().create().await.expect("a test user")
}

async fn server(name: &str) -> FrigateServer {
    create!(FrigateServer {
        name: name,
        base_url: "http://cogealac.nvr:5000",
    })
    .await
    .expect("a server row")
}

async fn camera(server_id: u64, name: &str) -> Camera {
    create!(Camera {
        server_id: server_id,
        name: name,
    })
    .await
    .expect("a camera row")
}

#[laravel::test]
async fn the_settings_page_renders_servers_cameras_and_the_sync_state(app: Application) {
    let server = server("home").await;
    create!(FrigateServer {
        name: "cabin",
        base_url: "http://cabin.nvr:5000",
        is_active: false,
    })
    .await
    .expect("a second server");
    camera(server.id, "curte").await;

    app.get("/settings")
        .acting_as(&user().await)
        .await
        .assert_ok()
        .assert_inertia()
        .component("Settings/Index")
        .has("servers")
        .has_count("servers", 2)
        .equals("servers.0.name", "home")
        .equals("servers.0.isActive", true)
        .equals("servers.0.hasCredentials", false)
        .missing("servers.0.password")
        .has("cameras")
        .has_count("cameras", 1)
        .equals("cameras.0.name", "curte")
        .equals("cameras.0.enabled", true)
        .has("syncStatus")
        .equals("syncStatus.state", "starting")
        .has("cache")
        .equals("cache.retentionDays", 180)
        .equals("cache.defaultDays", 180)
        .equals("cache.minDays", 7)
        .equals("cache.maxDays", 3650)
        .has("csrfToken")
        .etc();
}

#[laravel::test]
async fn saving_the_server_encrypts_the_password_and_keeps_it_out_of_the_page(app: Application) {
    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", "http://frigate.test:5000/"),
            ("username", "monitor"),
            ("password", "hunter2-long"),
            ("verify_tls", "0"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect_to("/settings")
        .assert_session_has(
            "status",
            "Server saved. The password is stored encrypted and is never sent back to the browser.",
        );

    let saved = FrigateServer::active()
        .await
        .expect("a query")
        .expect("the saved server");

    assert_eq!(saved.base_url, "http://frigate.test:5000");
    assert_eq!(saved.username.as_deref(), Some("monitor"));
    assert!(!saved.verify_tls);
    assert!(saved.is_active);

    let blob = saved.password_enc.as_deref().expect("an encrypted password");
    assert!(blob.starts_with(b"v1:"), "the AES-GCM envelope is stored");
    assert!(
        !blob
            .windows(b"hunter2-long".len())
            .any(|window| window == b"hunter2-long"),
        "the ciphertext must not contain the plaintext"
    );
    assert_eq!(saved.credentials().expect("readable").password, "hunter2-long");

    app.get("/settings")
        .acting_as(&user().await)
        .await
        .assert_ok()
        .assert_inertia()
        .equals("servers.0.hasCredentials", true)
        .equals("servers.0.username", "monitor")
        .missing("servers.0.password")
        .etc();
}

#[laravel::test]
async fn a_blank_password_keeps_the_stored_one_and_updates_the_username(app: Application) {
    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", "http://frigate.test:5000"),
            ("username", "monitor"),
            ("password", "hunter2-long"),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect();

    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", "http://frigate.test:5000"),
            ("username", "operator"),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect();

    let saved = FrigateServer::active()
        .await
        .expect("a query")
        .expect("the saved server");
    let credentials = saved.credentials().expect("the password survived");

    assert_eq!(credentials.username, "operator");
    assert_eq!(credentials.password, "hunter2-long");
}

#[laravel::test]
async fn clearing_the_username_removes_the_stored_credentials(app: Application) {
    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", "http://frigate.test:5000"),
            ("username", "monitor"),
            ("password", "hunter2-long"),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect();

    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", "http://frigate.test:5000"),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect();

    let saved = FrigateServer::active()
        .await
        .expect("a query")
        .expect("the saved server");

    assert!(saved.password_enc.is_none());
    assert!(!saved.has_credentials());
}

#[laravel::test]
async fn a_rejected_form_never_flashes_the_password(app: Application) {
    app.post("/settings/server")
        .acting_as(&user().await)
        .from("/settings")
        .form([
            ("base_url", "not-a-url"),
            ("username", "monitor"),
            ("password", "hunter2-long"),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect_back_with_errors(&["base_url"])
        .assert_session_missing_input("password");
}

#[laravel::test]
async fn activating_a_server_deactivates_the_others(app: Application) {
    let current = server("home").await;
    let other = create!(FrigateServer {
        name: "cabin",
        base_url: "http://cabin.nvr:5000",
        is_active: true,
    })
    .await
    .expect("a second server");

    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", current.base_url.as_str()),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect();

    let rows: Vec<FrigateServer> = FrigateServer::query()
        .order_by(laravel::db::col("id").asc())
        .get()
        .await
        .expect("the rows");

    assert!(rows.iter().find(|row| row.id == current.id).expect("home").is_active);
    assert!(
        !rows.iter().find(|row| row.id == other.id).expect("cabin").is_active,
        "v1 keeps a single active server"
    );
}

#[laravel::test]
async fn the_connection_test_reports_the_frigate_version(app: Application) {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .respond_with(ResponseTemplate::new(200).set_body_string("0.18.4-e078001"))
        .mount(&mock)
        .await;

    let body = app
        .post("/settings/server/test")
        .acting_as(&user().await)
        .form([("base_url", mock.uri().as_str())])
        .await
        .assert_ok()
        .json();

    assert_eq!(body["ok"], json!(true));
    assert_eq!(body["version"], json!("0.18.4-e078001"));
    assert_eq!(body["compatible"], json!(true));
    assert_eq!(body["reason"], json!(null));
    assert!(body["message"].as_str().expect("a message").contains("supported"));
}

#[laravel::test]
async fn the_connection_test_reports_a_refused_credential_without_echoing_it(app: Application) {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .respond_with(ResponseTemplate::new(401))
        .mount(&mock)
        .await;

    let body = app
        .post("/settings/server/test")
        .acting_as(&user().await)
        .form([
            ("base_url", mock.uri().as_str()),
            ("username", "monitor"),
            ("password", "hunter2-long"),
        ])
        .await
        .assert_ok()
        .json();

    assert_eq!(body["ok"], json!(false));
    assert_eq!(body["reason"], json!("unauthorized"));
    assert!(
        !body.to_string().contains("hunter2-long"),
        "the probe must never echo the submitted password"
    );
}

#[laravel::test]
async fn the_connection_test_logs_in_with_the_stored_password_when_the_field_is_blank(app: Application) {
    let mock = MockServer::start().await;
    let base_url = mock.uri();

    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .and(header("authorization", "Bearer test-jwt"))
        .respond_with(ResponseTemplate::new(200).set_body_string("0.18.4"))
        .with_priority(1)
        .mount(&mock)
        .await;
    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .respond_with(ResponseTemplate::new(401))
        .with_priority(5)
        .mount(&mock)
        .await;
    Mock::given(method("POST"))
        .and(path(LOGIN_PATH))
        .respond_with(ResponseTemplate::new(200).insert_header("set-cookie", "frigate_token=test-jwt; Path=/"))
        .mount(&mock)
        .await;

    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", base_url.as_str()),
            ("username", "monitor"),
            ("password", "hunter2-long"),
            ("verify_tls", "1"),
            ("is_active", "1"),
        ])
        .await
        .assert_redirect();

    let body = app
        .post("/settings/server/test")
        .acting_as(&user().await)
        .form([("base_url", base_url.as_str()), ("username", "monitor")])
        .await
        .assert_ok()
        .json();

    assert_eq!(body["ok"], json!(true));
    assert_eq!(body["version"], json!("0.18.4"));
    assert_eq!(body["reason"], json!(null));
}

#[laravel::test]
async fn a_camera_visibility_and_display_name_are_saved(app: Application) {
    let server = server("home").await;
    camera(server.id, "curte").await;

    app.post("/settings/cameras/curte")
        .acting_as(&user().await)
        .form([("friendly_name", "Front yard"), ("enabled", "0")])
        .await
        .assert_redirect_to("/settings");

    let saved = Camera::query()
        .filter(Camera::name.eq("curte"))
        .first()
        .await
        .expect("a query")
        .expect("the camera");

    assert_eq!(saved.friendly_name.as_deref(), Some("Front yard"));
    assert!(!saved.enabled);

    app.get("/settings")
        .acting_as(&user().await)
        .await
        .assert_ok()
        .assert_inertia()
        .equals("cameras.0.friendlyName", "Front yard")
        .equals("cameras.0.enabled", false)
        .etc();
}

#[laravel::test]
async fn an_unknown_camera_is_not_found(app: Application) {
    server("home").await;

    app.post("/settings/cameras/attic")
        .acting_as(&user().await)
        .form([("enabled", "1")])
        .await
        .assert_not_found();
}

#[laravel::test]
async fn cache_retention_is_persisted_and_validated(app: Application) {
    app.post("/settings/cache")
        .acting_as(&user().await)
        .form([("retention_days", "90")])
        .await
        .assert_redirect_to("/settings");

    let stored: Option<serde_json::Value> = laravel::db::table("settings")
        .filter(laravel::db::col("key").eq("cache.retention_days"))
        .value("value")
        .await
        .expect("the setting row");

    assert_eq!(stored, Some(json!(90)));

    app.get("/settings")
        .acting_as(&user().await)
        .await
        .assert_ok()
        .assert_inertia()
        .equals("cache.retentionDays", 90)
        .etc();

    app.post("/settings/cache")
        .acting_as(&user().await)
        .from("/settings")
        .form([("retention_days", "1")])
        .await
        .assert_redirect_back_with_errors(&["retention_days"]);
}

#[laravel::test]
async fn an_inactive_server_can_be_saved_without_credentials(app: Application) {
    app.post("/settings/server")
        .acting_as(&user().await)
        .form([
            ("base_url", "http://frigate.test:5000"),
            ("verify_tls", "1"),
            ("is_active", "0"),
        ])
        .await
        .assert_redirect_to("/settings");

    let saved = FrigateServer::query()
        .first()
        .await
        .expect("a query")
        .expect("the server row");

    assert!(!saved.is_active);
    assert!(!saved.has_credentials());
}

#[laravel::test]
async fn a_server_adopted_without_timestamps_still_renders(app: Application) {
    // `worker::adopt` inserts the row with the query builder, so `created_at`/`updated_at` are null.
    laravel::db::table("frigate_servers")
        .insert(values! {
            name: "adopted",
            base_url: "http://nvr.local:5000",
        })
        .await
        .expect("an adopted server");

    app.get("/settings")
        .acting_as(&user().await)
        .await
        .assert_ok()
        .assert_inertia()
        .equals("servers.0.name", "adopted")
        .equals("servers.0.baseUrl", "http://nvr.local:5000")
        .etc();
}

#[laravel::test]
async fn the_settings_page_requires_a_session(app: Application) {
    app.get("/settings").await.assert_redirect();
}

#[laravel::test]
async fn the_settings_writes_require_a_session(app: Application) {
    app.post("/settings/cache")
        .form([("retention_days", "90")])
        .await
        .assert_redirect();

    assert_eq!(
        laravel::db::table("settings").count().await.expect("a count"),
        0,
        "an unauthenticated request writes nothing"
    );
}

#[laravel::test]
async fn a_manual_sync_without_an_active_server_says_there_is_nothing_to_do(app: Application) {
    // An inactive row stops the worker from adopting FRIGATE_URL, so no real NVR is contacted.
    create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
        is_active: false,
    })
    .await
    .expect("an inactive server");

    app.post("/settings/sync")
        .acting_as(&user().await)
        .await
        .assert_redirect_to("/settings")
        .assert_session_has(
            "status",
            "No Frigate server is configured, so there is nothing to sync.",
        );
}
