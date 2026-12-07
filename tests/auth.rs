//! Session login, the Frigate JWT cookie, its refresh and logout, and the credential storage.
//!
//! Frigate is always a `wiremock` server here; no test talks to the live NVR.

use app::models::{FrigateServer, User};
use laravel::db;
use laravel::model::create;
use laravel::testing::TestResponse;
use laravel::testing::prelude::*;
use serde_json::json;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const PASSWORD: &str = "correct-horse-battery";
const NVR_PASSWORD: &str = "nvr-viewer-secret";
const JWT: &str = "eyJhbGciOi.payload.signature";

async fn user() -> User {
    create!(User::factory() { password: PASSWORD }).await.unwrap()
}

async fn server(base_url: &str) -> FrigateServer {
    create!(FrigateServer {
        name: "home",
        base_url: base_url,
    })
    .await
    .unwrap()
}

async fn server_with_credentials(base_url: &str) -> FrigateServer {
    let mut server = server(base_url).await;
    server.save_credentials("viewer", NVR_PASSWORD).await.unwrap();

    server
}

async fn mock_auth_enabled(nvr: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/api/config"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({ "auth": { "enabled": true, "cookie_name": "frigate_token" } })),
        )
        .mount(nvr)
        .await;
}

async fn mock_auth_disabled(nvr: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/api/config"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "auth": { "enabled": false } })))
        .mount(nvr)
        .await;
}

async fn mock_login(nvr: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/api/login"))
        .respond_with(ResponseTemplate::new(200).insert_header(
            "set-cookie",
            format!("frigate_token={JWT}; Path=/; HttpOnly; SameSite=Lax"),
        ))
        .mount(nvr)
        .await;
}

fn frigate_cookie(response: &TestResponse) -> String {
    response
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .find(|value| value.starts_with("frigate_token="))
        .expect("the response sets the frigate_token cookie")
        .to_owned()
}

#[laravel::test]
async fn a_correct_password_starts_a_local_session(app: Application) -> laravel::Result<()> {
    let user = user().await;

    let response = app
        .post("/login")
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await;

    response.assert_redirect_to("/events").assert_authenticated_as(&user);

    app.get("/events").with_cookies_from(&response).await.assert_ok();

    Ok(())
}

#[laravel::test]
async fn login_returns_to_the_page_the_guest_asked_for(app: Application) -> laravel::Result<()> {
    let user = user().await;

    let guest = app.get("/timeline").await;

    guest.assert_redirect_to("/login");

    app.post("/login")
        .with_cookies_from(&guest)
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await
        .assert_redirect_to("/timeline");

    Ok(())
}

#[laravel::test]
async fn a_wrong_password_and_an_unknown_email_fail_the_same_way(app: Application) -> laravel::Result<()> {
    let user = user().await;

    app.post("/login")
        .from("/login")
        .form([("email", user.email.as_str()), ("password", "wrong-password")])
        .await
        .assert_redirect_back_with_errors(&["email"])
        .assert_invalid_messages(&[("email", "These credentials do not match our records.")])
        .assert_guest();

    app.post("/login")
        .from("/login")
        .form([("email", "nobody@example.com"), ("password", PASSWORD)])
        .await
        .assert_redirect_back_with_errors(&["email"])
        .assert_invalid_messages(&[("email", "These credentials do not match our records.")])
        .assert_guest();

    Ok(())
}

#[laravel::test]
async fn five_failed_attempts_throttle_the_sixth(app: Application) -> laravel::Result<()> {
    for _ in 0..5 {
        app.post("/login")
            .from("/login")
            .form([("email", "nobody@example.com"), ("password", "wrong-password")])
            .await
            .assert_redirect();
    }

    app.post("/login")
        .from("/login")
        .form([("email", "nobody@example.com"), ("password", "wrong-password")])
        .await
        .assert_status(429)
        .assert_header("retry-after", "60");

    Ok(())
}

#[laravel::test]
async fn login_sets_the_frigate_cookie_with_the_required_flags(app: Application) -> laravel::Result<()> {
    let nvr = MockServer::start().await;
    mock_auth_enabled(&nvr).await;
    mock_login(&nvr).await;

    server_with_credentials(&nvr.uri()).await;
    let user = user().await;

    let response = app
        .post("/login")
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await;

    response.assert_redirect_to("/events");

    let cookie = frigate_cookie(&response);
    let lower = cookie.to_ascii_lowercase();

    assert!(cookie.contains(&format!("frigate_token={JWT}")), "{cookie}");
    assert!(lower.contains("httponly"), "{cookie}");
    assert!(lower.contains("path=/frigate"), "{cookie}");
    assert!(lower.contains("samesite=lax"), "{cookie}");
    assert!(!lower.contains("secure"), "plain HTTP must not set Secure: {cookie}");

    response.assert_dont_see(NVR_PASSWORD);

    Ok(())
}

#[laravel::test]
async fn refresh_renews_the_frigate_cookie(app: Application) -> laravel::Result<()> {
    let nvr = MockServer::start().await;
    mock_auth_enabled(&nvr).await;
    mock_login(&nvr).await;

    server_with_credentials(&nvr.uri()).await;
    let user = user().await;

    let login = app
        .post("/login")
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await;

    let response = app.post("/auth/refresh").with_cookies_from(&login).await;

    response.assert_ok().assert_json(json!({ "refreshed": true }));

    assert!(frigate_cookie(&response).contains(&format!("frigate_token={JWT}")));

    Ok(())
}

#[laravel::test]
async fn refresh_is_a_successful_no_op_when_frigate_auth_is_off(app: Application) -> laravel::Result<()> {
    let nvr = MockServer::start().await;
    mock_auth_disabled(&nvr).await;

    server_with_credentials(&nvr.uri()).await;
    let user = user().await;

    let login = app
        .post("/login")
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await;

    login.assert_cookie_missing("frigate_token");

    app.post("/auth/refresh")
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_json(json!({ "refreshed": false }))
        .assert_cookie_missing("frigate_token");

    Ok(())
}

#[laravel::test]
async fn logout_clears_the_session_and_the_frigate_cookie(app: Application) -> laravel::Result<()> {
    let nvr = MockServer::start().await;
    mock_auth_enabled(&nvr).await;
    mock_login(&nvr).await;

    server_with_credentials(&nvr.uri()).await;
    let user = user().await;

    let login = app
        .post("/login")
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await;

    let logout = app.post("/logout").with_cookies_from(&login).await;

    logout
        .assert_redirect_to("/login")
        .assert_cookie_expired("frigate_token");

    // Same path as when it was set, or the browser keeps its copy.
    assert!(frigate_cookie(&logout).to_ascii_lowercase().contains("path=/frigate"));

    app.get("/events")
        .with_cookies_from(&logout)
        .await
        .assert_redirect_to("/login");

    Ok(())
}

#[laravel::test]
async fn guests_are_redirected_to_the_login_page(app: Application) -> laravel::Result<()> {
    app.get("/events").await.assert_redirect_to("/login");

    let page = app.get("/login").await.assert_ok().assert_inertia();
    page.component("Auth/Login").has("csrfToken");

    Ok(())
}

#[laravel::test]
async fn credentials_are_stored_as_aes_gcm_ciphertext(_app: Application) -> laravel::Result<()> {
    let mut server = server("http://127.0.0.1:9").await;
    server.save_credentials("viewer", NVR_PASSWORD).await.unwrap();

    let first = stored_password(&server.id).await;

    assert!(
        !first
            .windows(NVR_PASSWORD.len())
            .any(|window| window == NVR_PASSWORD.as_bytes()),
        "the plaintext password must not reach the database"
    );
    assert_eq!(
        server.credentials().expect("credentials decrypt").password,
        NVR_PASSWORD
    );

    server.save_credentials("viewer", "another-secret").await.unwrap();
    let second = stored_password(&server.id).await;

    assert_ne!(first, second, "a fresh IV must produce a different ciphertext");

    Ok(())
}

#[laravel::test]
async fn no_credential_reaches_a_page_body_or_its_props(app: Application) -> laravel::Result<()> {
    let nvr = MockServer::start().await;
    mock_auth_disabled(&nvr).await;

    server_with_credentials(&nvr.uri()).await;
    let user = user().await;

    app.get("/login")
        .await
        .assert_ok()
        .assert_dont_see(NVR_PASSWORD)
        .assert_dont_see(PASSWORD);

    let login = app
        .post("/login")
        .form([("email", user.email.as_str()), ("password", PASSWORD)])
        .await;

    login.assert_dont_see(NVR_PASSWORD).assert_dont_see(PASSWORD);

    app.get("/events")
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_dont_see(NVR_PASSWORD)
        .assert_dont_see(PASSWORD);

    Ok(())
}

async fn stored_password(server_id: &u64) -> Vec<u8> {
    db::query!("SELECT password_enc FROM frigate_servers WHERE id = {server_id}")
        .scalar::<Vec<u8>>()
        .await
        .unwrap()
        .expect("password_enc is set")
}
