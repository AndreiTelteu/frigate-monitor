//! Frigate `POST /api/login`, its cookie, and the probe that says whether auth is enabled.
//!
//! The probe reads `GET /api/config` (`auth.enabled`), which the live 0.18.4 build serves
//! anonymously even with auth on. A 401/403 there still means "auth is on"; a build that doesn't
//! answer the probe is treated as unknown and the login is attempted when credentials exist.
//! When auth is off — or credentials aren't configured — the whole step is skipped and the local
//! session works on its own, which is the documented LAN fallback.

use std::time::{Duration, Instant};

use laravel::cookie::{Cookie, SameSite};
use reqwest::header::{HeaderMap, SET_COOKIE};
use serde_json::{Value, json};

use crate::auth::{FRIGATE_COOKIE, FRIGATE_COOKIE_PATH};
use crate::models::FrigateServer;
use crate::telemetry::{correlation, metrics, redaction::Secret};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

/// What a login attempt produced.
#[derive(Clone, PartialEq, Eq)]
pub enum LoginOutcome {
    /// Frigate issued a JWT for the stored credentials.
    Token(String),
    /// There was nothing to log in to; the local session is the whole story.
    Skipped(SkipReason),
    /// Frigate is behind auth but refused the stored credentials.
    Rejected,
    /// Frigate couldn't be reached or answered unexpectedly.
    Unavailable,
}

// A JWT must never reach a log line through `{:?}`.
impl std::fmt::Debug for LoginOutcome {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Token(_) => write!(formatter, "Token({Secret})"),
            Self::Skipped(reason) => formatter.debug_tuple("Skipped").field(reason).finish(),
            Self::Rejected => formatter.write_str("Rejected"),
            Self::Unavailable => formatter.write_str("Unavailable"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    NoCredentials,
    AuthDisabled,
}

/// Log in to Frigate with the server's encrypted credentials, if it needs a login at all.
pub async fn login(server: &FrigateServer) -> LoginOutcome {
    let Some(credentials) = server.credentials() else {
        return LoginOutcome::Skipped(SkipReason::NoCredentials);
    };

    let Some(client) = client(server) else {
        return LoginOutcome::Unavailable;
    };

    match auth_mode(&client, server).await {
        AuthMode::Disabled => LoginOutcome::Skipped(SkipReason::AuthDisabled),
        AuthMode::Enabled | AuthMode::Unknown => {
            post_login(&client, server, &credentials.username, &credentials.password).await
        }
    }
}

/// The browser cookie: HttpOnly, scoped to the proxy prefix, never readable from JavaScript.
pub fn cookie(token: &str) -> Cookie {
    Cookie::new(FRIGATE_COOKIE, token)
        .path(FRIGATE_COOKIE_PATH)
        .same_site(SameSite::Lax)
        .http_only(true)
        .secure(secure_cookie())
}

/// The cookie is `Secure` unless `FRIGATE_COOKIE_SECURE` says otherwise. Unset follows `APP_URL`,
/// like the session cookie: HTTPS gets `Secure`, plain-HTTP local development does not, so the
/// cookie isn't silently dropped before anyone can log in. Set `FRIGATE_COOKIE_SECURE=true` in
/// production (or behind a TLS-terminating proxy) to force it.
fn secure_cookie() -> bool {
    match std::env::var("FRIGATE_COOKIE_SECURE") {
        Ok(value) => matches!(value.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"),
        Err(_) => laravel::config().app.url.starts_with("https://"),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuthMode {
    Enabled,
    Disabled,
    Unknown,
}

async fn auth_mode(client: &reqwest::Client, server: &FrigateServer) -> AuthMode {
    let Some(base) = base_url(server) else {
        return AuthMode::Unknown;
    };

    let Ok(response) = client.get(format!("{base}/api/config")).send().await else {
        return AuthMode::Unknown;
    };

    match response.status().as_u16() {
        200 => match response.json::<Value>().await {
            Ok(config) => match config
                .get("auth")
                .and_then(|auth| auth.get("enabled"))
                .and_then(Value::as_bool)
            {
                Some(true) => AuthMode::Enabled,
                Some(false) => AuthMode::Disabled,
                None => AuthMode::Unknown,
            },
            Err(_) => AuthMode::Unknown,
        },
        401 | 403 => AuthMode::Enabled,
        _ => AuthMode::Unknown,
    }
}

async fn post_login(client: &reqwest::Client, server: &FrigateServer, user: &str, password: &str) -> LoginOutcome {
    let Some(base) = base_url(server) else {
        return LoginOutcome::Unavailable;
    };

    let started = Instant::now();
    let mut request = client
        .post(format!("{base}/api/login"))
        .json(&json!({ "user": user, "password": password }));

    if let Some(id) = correlation::current() {
        request = request.header(correlation::HEADER, id.as_ref());
    }

    let outcome = match request.send().await {
        Ok(response) => match response.status().as_u16() {
            200 => {
                let headers = response.headers().clone();
                let body = response.text().await.unwrap_or_default();

                match token_from_headers(&headers).or_else(|| token_from_body(&body)) {
                    Some(token) => LoginOutcome::Token(token),
                    // A 200 without a JWT means this build doesn't issue one (auth effectively off).
                    None => LoginOutcome::Skipped(SkipReason::AuthDisabled),
                }
            }
            401 | 403 => LoginOutcome::Rejected,
            // No login route at all: auth is disabled on this build.
            404 | 405 => LoginOutcome::Skipped(SkipReason::AuthDisabled),
            _ => LoginOutcome::Unavailable,
        },
        Err(_) => LoginOutcome::Unavailable,
    };

    let result = match &outcome {
        LoginOutcome::Token(_) => "ok",
        LoginOutcome::Skipped(_) => "skipped",
        LoginOutcome::Rejected => "rejected",
        LoginOutcome::Unavailable => "unavailable",
    };

    metrics::upstream_request("/api/login", result, started.elapsed());

    outcome
}

fn client(server: &FrigateServer) -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent(concat!("frigate-monitor/", env!("CARGO_PKG_VERSION")))
        .danger_accept_invalid_certs(!server.verify_tls)
        .build()
        .ok()
}

fn base_url(server: &FrigateServer) -> Option<String> {
    let base = server.base_url.trim().trim_end_matches('/');

    (base.starts_with("http://") || base.starts_with("https://")).then(|| base.to_owned())
}

fn token_from_headers(headers: &HeaderMap) -> Option<String> {
    headers.get_all(SET_COOKIE).iter().find_map(|value| {
        let cookie = value.to_str().ok()?.split(';').next()?;
        let (name, token) = cookie.split_once('=')?;

        (name.trim() == FRIGATE_COOKIE)
            .then(|| token.trim().to_owned())
            .filter(|token| !token.is_empty())
    })
}

/// Older Frigate builds answered `POST /api/login` with `{"access_token": "..."}` instead of a
/// cookie; accept both so the endpoint's shape doesn't decide whether the feature works.
fn token_from_body(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;

    ["access_token", "token"].into_iter().find_map(|key| {
        value
            .get(key)?
            .as_str()
            .filter(|token| !token.is_empty())
            .map(str::to_owned)
    })
}
