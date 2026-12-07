//! `/api/health`: the aggregate the shell banner reads.
//!
//! Frigate and go2rtc are always `wiremock` servers; the only real dependency is the test's own
//! PostgreSQL. The interesting cases are the unhappy ones — a wrong version, an upstream that is
//! down and then back, an upstream that is merely slow, and a dead Redis — because each one has to
//! stay visible without making the endpoint slow or fatal.

use std::time::{Duration, Instant};

use app::models::{FrigateServer, User};
use laravel::db::{self, values};
use laravel::model::create;
use laravel::testing::prelude::*;
use serde_json::json;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const VERSION_PATH: &str = "/api/version";
const GO2RTC_PATH: &str = "/api/go2rtc/streams";

async fn server(base_url: &str) -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: base_url,
    })
    .await
    .expect("a server row")
}

async fn user() -> User {
    User::factory().create().await.expect("a test user")
}

async fn mount_version(mock: &MockServer, body: &str) {
    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .respond_with(ResponseTemplate::new(200).set_body_string(body))
        .mount(mock)
        .await;
}

async fn mount_go2rtc(mock: &MockServer, status: u16) {
    Mock::given(method("GET"))
        .and(path(GO2RTC_PATH))
        .respond_with(if status == 200 {
            ResponseTemplate::new(200).set_body_json(json!({}))
        } else {
            ResponseTemplate::new(status)
        })
        .mount(mock)
        .await;
}

/// A 0.17 build is reachable but unsupported: the endpoint keeps working, and exact seek and
/// timeline are disabled explicitly in the payload.
#[laravel::test]
async fn a_version_mismatch_disables_exact_seek_and_timeline(app: Application) {
    let mock = MockServer::start().await;
    mount_version(&mock, "0.17.9-f00d").await;
    mount_go2rtc(&mock, 200).await;
    server(&mock.uri()).await;

    let body = app.get("/api/health").acting_as(&user().await).await.assert_ok().json();

    assert_eq!(body["app"]["ok"], json!(true));
    assert_eq!(body["frigate"]["ok"], json!(true));
    assert_eq!(
        body["frigate"]["version"],
        json!("0.17.9-f00d"),
        "the real build string"
    );
    assert_eq!(body["frigate"]["compatible"], json!(false));
    assert_eq!(body["go2rtc"]["ok"], json!(true));
    assert_eq!(body["capabilities"]["exactSeek"], json!(false));
    assert_eq!(body["capabilities"]["timeline"], json!(false));
    assert_eq!(
        body["capabilities"]["live"],
        json!(true),
        "live does not depend on the version"
    );
    assert!(
        body["frigate"]["latencyMs"].as_u64().is_some(),
        "latency is measured on the real /api/version call"
    );
}

/// 0.18.4 is the supported build: everything stays on and the latency is a real measurement.
#[laravel::test]
async fn a_supported_build_keeps_every_feature_enabled(app: Application) {
    let mock = MockServer::start().await;
    mount_version(&mock, "0.18.4-e078001").await;
    mount_go2rtc(&mock, 200).await;
    server(&mock.uri()).await;

    let body = app.get("/api/health").acting_as(&user().await).await.assert_ok().json();

    assert_eq!(body["frigate"]["compatible"], json!(true));
    assert_eq!(body["capabilities"]["exactSeek"], json!(true));
    assert_eq!(body["capabilities"]["timeline"], json!(true));
    assert_eq!(body["capabilities"]["live"], json!(true));
    assert_eq!(body["go2rtc"], json!({ "ok": true, "reason": null }));
}

/// Frigate down is visible as `ok: false` with a stable reason, and the same probe turns green
/// once the upstream answers again — the banner disappears without a restart.
#[laravel::test]
async fn an_unreachable_frigate_is_reported_and_recovers(app: Application) {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .respond_with(ResponseTemplate::new(503))
        .mount(&mock)
        .await;
    mount_go2rtc(&mock, 503).await;
    server(&mock.uri()).await;

    let app_user = user().await;
    let down = app.get("/api/health").acting_as(&app_user).await.assert_ok().json();

    assert_eq!(down["frigate"]["ok"], json!(false));
    assert_eq!(down["frigate"]["version"], json!(null));
    assert_eq!(
        down["frigate"]["compatible"],
        json!(null),
        "an outage is not a version mismatch"
    );
    assert_eq!(down["frigate"]["reason"], json!("upstream"));
    assert_eq!(
        down["capabilities"]["exactSeek"],
        json!(true),
        "features stay on while unknown"
    );
    assert_eq!(down["go2rtc"]["ok"], json!(false));

    mock.reset().await;
    mount_version(&mock, "0.18.4-e078001").await;
    mount_go2rtc(&mock, 200).await;

    let up = app.get("/api/health").acting_as(&app_user).await.assert_ok().json();

    assert_eq!(up["frigate"]["ok"], json!(true));
    assert_eq!(up["frigate"]["compatible"], json!(true));
    assert_eq!(up["frigate"]["reason"], json!(null));
    assert_eq!(up["go2rtc"]["ok"], json!(true));
}

/// A slow Frigate is bounded by the probe budget: the endpoint answers in seconds, not in the
/// client's production timeout, and says the probe timed out.
#[laravel::test]
async fn a_slow_frigate_does_not_hold_the_health_endpoint(app: Application) {
    let mock = MockServer::start().await;
    for route in [VERSION_PATH, GO2RTC_PATH] {
        Mock::given(method("GET"))
            .and(path(route))
            .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_secs(10)))
            .mount(&mock)
            .await;
    }
    server(&mock.uri()).await;

    let user = user().await;
    let started = Instant::now();
    let response = app.get("/api/health").acting_as(&user).await;
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_secs(3),
        "health took {elapsed:?} while Frigate was slow"
    );

    let body = response.assert_ok().json();

    assert_eq!(body["frigate"]["ok"], json!(false));
    assert_eq!(body["frigate"]["reason"], json!("timeout"));
    assert_eq!(body["go2rtc"]["ok"], json!(false));
}

/// go2rtc down is its own degradation: Frigate and its version are fine, only live is unavailable.
#[laravel::test]
async fn a_down_go2rtc_disables_only_live(app: Application) {
    let mock = MockServer::start().await;
    mount_version(&mock, "0.18.4-e078001").await;
    mount_go2rtc(&mock, 500).await;
    server(&mock.uri()).await;

    let body = app.get("/api/health").acting_as(&user().await).await.assert_ok().json();

    assert_eq!(body["frigate"]["ok"], json!(true));
    assert_eq!(body["go2rtc"]["ok"], json!(false));
    assert_eq!(body["go2rtc"]["reason"], json!("upstream"));
    assert_eq!(body["capabilities"]["live"], json!(false));
    assert_eq!(body["capabilities"]["exactSeek"], json!(true));
}

/// A restart empties the in-process worker state. That must not read as healthy: the payload says
/// `starting` and reports the persisted watermark, which is all the banner needs to say
/// "showing cached data" honestly.
#[laravel::test]
async fn a_restart_is_starting_rather_than_healthy(app: Application) {
    let mock = MockServer::start().await;
    mount_version(&mock, "0.18.4-e078001").await;
    mount_go2rtc(&mock, 200).await;

    let server = server(&mock.uri()).await;
    db::table("sync_cursors")
        .insert(values! {
            server_id: server.id,
            camera: "curte",
            last_event_ts: 1_700_000_000.0_f64,
        })
        .await
        .expect("a persisted cursor");

    let body = app.get("/api/health").acting_as(&user().await).await.assert_ok().json();

    assert_eq!(body["sync"]["state"], json!("starting"));
    assert_eq!(body["sync"]["ok"], json!(null), "no cycle has reported in this process");
    assert_eq!(body["sync"]["lastSyncAt"], json!(null));
    assert_eq!(body["sync"]["stale"], json!(false), "starting already says why");
    assert_eq!(body["sync"]["cached"]["syncedCameras"], json!(1));
    assert_eq!(body["sync"]["cached"]["newestEventAt"], json!(1_700_000_000.0));
    assert_eq!(body["sync"]["servers"], json!([]));
}

/// A Redis at a closed port is a degradation: health still answers 200 and quickly.
#[laravel::test(app = app_with_dead_dependencies)]
async fn a_down_redis_degrades_without_failing_health(app: Application) {
    // No `frigate_servers` row, so the probe falls back to the same closed port the app's own
    // `FRIGATE_URL` would name; the Redis URL comes from the test application's configuration.
    server("http://127.0.0.1:1").await;

    let started = Instant::now();
    let response = app.get("/api/health").acting_as(&user().await).await;
    let elapsed = started.elapsed();

    assert!(
        elapsed < Duration::from_secs(3),
        "health took {elapsed:?} with a dead Redis and a dead Frigate"
    );

    let body = response.assert_ok().json();

    assert_eq!(body["app"]["ok"], json!(true), "the app itself is still up");
    assert_eq!(body["redis"]["ok"], json!(false), "a dead Redis is reported, not fatal");
    assert_eq!(body["frigate"]["ok"], json!(false));

    // Windows reports a closed port as neither a refusal nor a timeout consistently; both are
    // "down", and the banner reads the boolean, not the code.
    for service in ["redis", "frigate"] {
        let reason = body[service]["reason"].as_str().unwrap_or_default();

        assert!(
            matches!(reason, "unreachable" | "timeout"),
            "{service} reported reason {reason:?}"
        );
    }
}

/// Both dependency URLs point at a closed port, so neither probe can succeed; the app, its
/// database and the endpoint itself still work.
fn app_with_dead_dependencies() -> Application {
    app::testing::configure()
        .with_env("REDIS_URL", "redis://127.0.0.1:1")
        .create()
}

/// Health never leaks a URL or a credential, even when the probe fails with a transport error.
#[laravel::test]
async fn an_outage_does_not_leak_the_upstream_address(app: Application) {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VERSION_PATH))
        .respond_with(ResponseTemplate::new(503))
        .mount(&mock)
        .await;
    mount_go2rtc(&mock, 503).await;
    let host = mock.uri();
    server(&host).await;

    let body = app.get("/api/health").acting_as(&user().await).await.assert_ok().json();
    let rendered = body.to_string();

    assert!(
        !rendered.contains(&host),
        "the health body must not echo the upstream URL"
    );
    assert!(!rendered.contains("127.0.0.1"));
    assert!(body["sync"]["servers"].is_array());
}
