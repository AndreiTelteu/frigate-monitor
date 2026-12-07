//! `GET /metrics`, its feature flag, and the correlation/redaction properties behind it.
//!
//! The endpoint is a scrape document, so "valid" means every non-comment line is
//! `name{labels} value` with a numeric value. The redaction test is the important one: a request
//! may carry a JWT in a query string or a cookie, and neither may end up in a label or the body.

use std::time::Duration;

use app::auth::LoginOutcome;
use app::frigate::{ClientConfig, FrigateClient};
use app::models::User;
use app::telemetry::{correlation, redaction};
use laravel::testing::prelude::*;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn metrics_app() -> Application {
    app::testing::configure().with_env("METRICS_ENABLED", "true").create()
}

async fn user() -> User {
    User::factory().create().await.expect("a test user")
}

/// Off by default: a fresh deployment answers 404, even to a signed-in user.
#[laravel::test]
async fn metrics_are_hidden_until_the_flag_is_enabled(app: Application) {
    app.get("/metrics").acting_as(&user().await).await.assert_status(404);
}

/// Enabled is not public: the session guard still runs first.
#[laravel::test(app = metrics_app)]
async fn metrics_require_a_session(app: Application) {
    app.get("/metrics").await.assert_redirect();
}

/// The body is the Prometheus text format, and the request that just ran is in it.
#[laravel::test(app = metrics_app)]
async fn metrics_render_a_valid_exposition_document(app: Application) {
    let user = user().await;

    app.get("/api/version").acting_as(&user).await.assert_ok();

    let response = app.get("/metrics").acting_as(&user).await;

    response
        .assert_ok()
        .assert_header_contains("content-type", "text/plain")
        .assert_header("cache-control", "no-store");

    let body = response.text();

    assert!(body.contains("# HELP frigate_monitor_up"), "{body}");
    assert!(body.contains("# TYPE frigate_monitor_up gauge"), "{body}");
    assert!(
        body.contains("# TYPE frigate_monitor_http_requests_total counter"),
        "{body}"
    );
    assert!(
        body.contains("# TYPE frigate_monitor_http_request_duration_seconds summary"),
        "{body}"
    );
    assert!(
        body.contains("frigate_monitor_sse_subscribers 0"),
        "no stream is open: {body}"
    );

    let request = body
        .lines()
        .find(|line| {
            line.starts_with(
                "frigate_monitor_http_requests_total{method=\"GET\",route=\"/api/version\",status=\"200\"} ",
            )
        })
        .unwrap_or_else(|| panic!("the version request is not counted: {body}"));
    let counted = request
        .rsplit_once(' ')
        .and_then(|(_, value)| value.parse::<u64>().ok())
        .expect("a counter value");

    assert!(counted >= 1, "at least this test's request is counted");

    for line in body.lines().filter(|line| !line.starts_with('#') && !line.is_empty()) {
        let (sample, value) = line.rsplit_once(' ').unwrap_or_else(|| panic!("no value in {line:?}"));

        assert!(
            sample.starts_with("frigate_monitor_"),
            "unexpected sample name: {line:?}"
        );
        assert!(value.parse::<f64>().is_ok(), "not a number: {line:?}");
    }
}

/// A JWT in a query string or a cookie never reaches a label or the scrape body.
#[laravel::test(app = metrics_app)]
async fn metrics_do_not_echo_credentials(app: Application) {
    const JWT: &str = "eyJhbGciOiJIUzI1NiJ9.super-secret-signature";

    let user = user().await;

    app.get("/api/version")
        .header("cookie", format!("frigate_token={JWT}"))
        .header("x-request-id", "metrics-redaction-1")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_header("x-request-id", "metrics-redaction-1");

    let body = app.get("/metrics").acting_as(&user).await.text();

    assert!(!body.contains(JWT), "the scrape body leaked the JWT: {body}");
    assert!(
        !body.contains("frigate_token"),
        "the scrape body leaked the cookie name: {body}"
    );
    assert!(!body.contains("super-secret"), "{body}");
}

/// A request's ID reaches the Frigate client as `X-Request-Id`, so one grep follows the chain.
#[tokio::test]
async fn upstream_calls_carry_the_request_id() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/version"))
        .and(header("x-request-id", "req-metrics-1"))
        .respond_with(ResponseTemplate::new(200).set_body_string("0.18.4-e078001"))
        .expect(1)
        .mount(&server)
        .await;

    let client = FrigateClient::new(
        ClientConfig::new(server.uri())
            .with_timeouts(Duration::from_secs(2), Duration::from_secs(3))
            .with_retries(0, Duration::ZERO),
    )
    .unwrap();

    let version = correlation::scoped("req-metrics-1", async { client.version().await })
        .await
        .expect("the mocked version");

    assert_eq!(version.to_string(), "0.18.4-e078001");
    server.verify().await;
}

/// The two real credential surfaces render as `<redacted>`, whatever field they sit in.
#[test]
fn credential_debug_output_is_redacted() {
    const JWT: &str = "eyJhbGciOiJIUzI1NiJ9.super-secret-signature";

    let config = ClientConfig::new("http://frigate.local:5000")
        .with_token(JWT)
        .unwrap()
        .with_cookie(format!("frigate_token={JWT}"))
        .unwrap();
    let rendered = format!("{config:?}");

    assert!(!rendered.contains(JWT), "{rendered}");
    assert!(rendered.contains("<redacted>"), "{rendered}");

    let login = format!("{:?}", LoginOutcome::Token(JWT.to_owned()));

    assert_eq!(login, "Token(<redacted>)");
    assert!(!login.contains(JWT));
}

/// Query parameters are dropped before a path can become a log field or a metric label.
#[test]
fn query_strings_are_not_kept() {
    assert_eq!(redaction::safe_path("/api/events?token=secret"), "/api/events");
    assert_eq!(redaction::safe_path("/api/events"), "/api/events");
}
