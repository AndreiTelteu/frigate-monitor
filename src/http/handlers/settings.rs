//! `GET /settings` and the form posts behind it: the Frigate server, its credentials, the camera
//! catalogue, the metadata retention and a manual sync cycle.
//!
//! The credential rule is one-way: the page prints whether a password is stored, never the
//! password itself, and the only path that writes it is [`FrigateServer::save_credentials`], which
//! encrypts with `APP_KEY`. A failed test shows a stable reason code and a fixed sentence, never
//! the upstream URL or the credential.

use std::time::{Duration, Instant};

use laravel::auth::Authenticated;
use laravel::db::{self, col, values};
use laravel::hash::Password;
use laravel::inertia::{self, Page};
use laravel::model::{create, update};
use laravel::prelude::*;
use laravel::validation::ValidRequest;
use reqwest::header::{HeaderMap, SET_COOKIE};
use serde::Serialize;
use serde_json::json;

use crate::auth::FRIGATE_COOKIE;
use crate::frigate::Version;
use crate::http::handlers::api::health::{Cached, Reason, SyncHealth};
use crate::models::setting::{self, Setting};
use crate::models::{Camera, FrigateServer, User};
use crate::sync::{state, worker};

/// A manual cycle waits for Frigate's own timeouts; the request does not wait forever.
const SYNC_BUDGET: Duration = Duration::from_secs(20);

/// The probe is a fast reachability check, not a sync: short timeouts, no retries.
const PROBE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const PROBE_REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

pub async fn index(request: Request) -> laravel::Result<Page> {
    let servers = FrigateServer::query().order_by(col("id").asc()).get().await?;
    let cameras = Camera::query().order_by(col("name").asc()).get().await?;
    let configured = servers.iter().filter(|server| server.is_active).count();

    let cached = Cached {
        synced_cameras: db::table("sync_cursors").count().await.unwrap_or(0),
        newest_event_at: db::table("sync_cursors").max("last_event_ts").await.unwrap_or(None),
    };
    let sync = SyncHealth::of(
        &state::Health::shared().snapshot(),
        configured,
        cached,
        worker::now_seconds(),
    );

    let csrf_token = request.session().map(|session| session.token()).unwrap_or_default();

    Ok(inertia::render(
        "Settings/Index",
        SettingsPage {
            servers: servers.iter().map(ServerSummary::from).collect(),
            cameras: cameras.iter().map(CameraSummary::from).collect(),
            sync_status: sync,
            cache: CacheSettings {
                retention_days: Setting::retention_days().await?,
                default_days: setting::DEFAULT_RETENTION_DAYS,
                min_days: setting::MIN_RETENTION_DAYS,
                max_days: setting::MAX_RETENTION_DAYS,
            },
            csrf_token,
        },
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsPage {
    servers: Vec<ServerSummary>,
    cameras: Vec<CameraSummary>,
    sync_status: SyncHealth,
    cache: CacheSettings,
    csrf_token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerSummary {
    id: u64,
    name: String,
    base_url: String,
    username: Option<String>,
    verify_tls: bool,
    is_active: bool,
    /// Whether a password is stored. The value itself never leaves the server.
    has_credentials: bool,
    frigate_version: Option<String>,
    last_synced_at: Option<i64>,
    last_error: Option<String>,
}

impl From<&FrigateServer> for ServerSummary {
    fn from(server: &FrigateServer) -> Self {
        Self {
            id: server.id,
            name: server.name.clone(),
            base_url: server.base_url.clone(),
            username: server.username.clone(),
            verify_tls: server.verify_tls,
            is_active: server.is_active,
            has_credentials: server.has_credentials(),
            frigate_version: server.frigate_version.clone(),
            last_synced_at: server.last_synced_at.map(|at| at.as_second()),
            last_error: server.last_error.clone(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CameraSummary {
    id: u64,
    name: String,
    friendly_name: Option<String>,
    enabled: bool,
    width: Option<i32>,
    height: Option<i32>,
}

impl From<&Camera> for CameraSummary {
    fn from(camera: &Camera) -> Self {
        Self {
            id: camera.id,
            name: camera.name.clone(),
            friendly_name: camera.friendly_name.clone(),
            enabled: camera.enabled,
            width: camera.width,
            height: camera.height,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheSettings {
    retention_days: u32,
    default_days: u32,
    min_days: u32,
    max_days: u32,
}

pub mod servers {
    use super::*;

    #[laravel::input]
    #[validate(authenticated)]
    pub struct UpdateServer {
        #[validate(required, url, max_length(2048))]
        pub base_url: String,
        #[validate(max_length(255))]
        pub username: Option<String>,
        /// Write-only: `Password` is never echoed into old input.
        #[validate(max_length(1024))]
        pub password: Option<Password>,
        pub verify_tls: Option<bool>,
        pub is_active: Option<bool>,
    }

    pub async fn update(
        Authenticated(user): Authenticated<User>,
        input: ValidRequest<UpdateServer>,
    ) -> laravel::Result<Redirect> {
        let (form, request) = input.into_parts();
        let base_url = form.base_url.trim().trim_end_matches('/').to_owned();
        let username = form.username.as_deref().map(str::trim).filter(|name| !name.is_empty());

        let mut server = match FrigateServer::active().await? {
            Some(server) => server,
            None => match FrigateServer::query().order_by(col("id").asc()).first().await? {
                Some(server) => server,
                None => {
                    create!(FrigateServer {
                        name: "Frigate",
                        base_url: base_url.clone(),
                    })
                    .await?
                }
            },
        };

        let url_changed = server.base_url != base_url;
        let is_active = form.is_active.unwrap_or(server.is_active);

        update!(server {
            base_url: base_url,
            verify_tls: form.verify_tls.unwrap_or(server.verify_tls),
            is_active: is_active,
        })
        .await?;

        match (username, form.password.as_ref()) {
            (Some(username), Some(password)) if !password.as_str().is_empty() => {
                server.save_credentials(username, password.as_str()).await?;
            }
            (Some(username), _) => {
                update!(server {
                    username: username.to_owned()
                })
                .await?;
            }
            (None, _) => {
                update!(server {
                    username: None::<String>,
                    password_enc: None::<Vec<u8>>,
                })
                .await?;
            }
        }

        // v1 runs one server at a time: activating one deactivates the rest.
        if is_active {
            db::table("frigate_servers")
                .filter(col("id").ne(server.id))
                .filter(col("is_active").eq(true))
                .update(values! { is_active: false })
                .await?;
        }

        // A different NVR has a different version and error history; the local catalogue stays,
        // because the next cycle re-reads it and disables cameras the new server doesn't report.
        if url_changed {
            db::table("frigate_servers")
                .filter(col("id").eq(server.id))
                .update(values! {
                    frigate_version: None::<String>,
                    last_error: None::<String>,
                })
                .await?;
            state::Health::shared().forget(server.id);
        }

        audit(&request, &user, "settings.server.update");

        let status = if server.has_credentials() {
            "Server saved. The password is stored encrypted and is never sent back to the browser."
        } else {
            "Server saved without credentials. Frigate is contacted anonymously, which only works while its auth is off."
        };

        Ok(Redirect::to("/settings").with("status", status))
    }
}

pub mod server_tests {
    use super::*;

    #[laravel::input]
    #[validate(authenticated)]
    pub struct TestServer {
        #[validate(required, url, max_length(2048))]
        pub base_url: String,
        #[validate(max_length(255))]
        pub username: Option<String>,
        /// Blank keeps the stored password for the same address.
        #[validate(max_length(1024))]
        pub password: Option<Password>,
        pub verify_tls: Option<bool>,
    }

    /// `POST /settings/server/test` — a real `GET /api/version`, plus a Frigate login when the
    /// server asks for one. The answer never contains the password or the address.
    pub async fn store(_user: Authenticated<User>, Valid(form): Valid<TestServer>) -> Response {
        let base_url = form.base_url.trim().trim_end_matches('/').to_owned();
        let credentials = credentials_for(&form, &base_url).await;

        let probe = Probe::run(&base_url, form.verify_tls.unwrap_or(true), credentials).await;

        Json(probe).with_header("cache-control", "no-store")
    }

    /// A blank password falls back to the one stored for the same address (or the active server),
    /// but only when the submitted username matches; a password for another user is never guessed.
    async fn credentials_for(form: &TestServer, base_url: &str) -> Option<(String, String)> {
        let typed = form.username.as_deref().map(str::trim).filter(|name| !name.is_empty());

        if let Some(password) = &form.password {
            return typed.map(|user| (user.to_owned(), password.as_str().to_owned()));
        }

        let stored = match FrigateServer::query()
            .filter(FrigateServer::base_url.eq(base_url))
            .first()
            .await
        {
            Ok(Some(server)) => Some(server),
            _ => FrigateServer::active().await.unwrap_or(None),
        }?;
        let credentials = stored.credentials()?;

        match typed {
            Some(user) if user != credentials.username => None,
            _ => Some((credentials.username, credentials.password)),
        }
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Probe {
        ok: bool,
        version: Option<String>,
        compatible: Option<bool>,
        latency_ms: u64,
        reason: Option<Reason>,
        message: String,
    }

    impl Probe {
        /// 1. Ask `/api/version` anonymously — auth off answers here and the probe is done.
        /// 2. On 401/403, log in when credentials exist and retry with the JWT as a bearer token.
        ///
        /// The login is done with `reqwest` because `ClientConfig` has no TLS-verification or
        /// login support; this is the one exchange that must honour a per-server `verify_tls`.
        async fn run(base_url: &str, verify_tls: bool, credentials: Option<(String, String)>) -> Self {
            let started = Instant::now();

            let Ok(http) = reqwest::Client::builder()
                .connect_timeout(PROBE_CONNECT_TIMEOUT)
                .timeout(PROBE_REQUEST_TIMEOUT)
                .danger_accept_invalid_certs(!verify_tls)
                .user_agent(concat!("frigate-monitor/", env!("CARGO_PKG_VERSION")))
                .build()
            else {
                return Self::failed(started, Reason::InvalidConfig);
            };

            let first = version(&http, base_url, None).await;

            let outcome = match first {
                Ok(version) => Ok(version),
                Err(Reason::Unauthorized | Reason::Forbidden) => match credentials {
                    Some((username, password)) => match login(&http, base_url, &username, &password).await {
                        Ok(Some(jwt)) => version(&http, base_url, Some(&jwt)).await,
                        // A 200 without a cookie means this build issues no token; retry plainly.
                        Ok(None) => version(&http, base_url, None).await,
                        Err(reason) => Err(reason),
                    },
                    None => Err(Reason::Unauthorized),
                },
                Err(reason) => Err(reason),
            };

            match outcome {
                Ok(version) => Self {
                    ok: true,
                    compatible: Some(version.is_supported()),
                    version: Some(version.to_string()),
                    latency_ms: started.elapsed().as_millis() as u64,
                    reason: None,
                    message: if version.is_supported() {
                        "Frigate answered. This build is supported.".to_owned()
                    } else {
                        "Frigate answered, but this build is not 0.18.x; exact seek and timelines stay off.".to_owned()
                    },
                },
                Err(reason) => Self::failed(started, reason),
            }
        }

        fn failed(started: Instant, reason: Reason) -> Self {
            Self {
                ok: false,
                version: None,
                compatible: None,
                latency_ms: started.elapsed().as_millis() as u64,
                reason: Some(reason),
                message: message(reason).to_owned(),
            }
        }
    }

    /// `GET /api/version`; the body is plain text, not JSON.
    async fn version(
        http: &reqwest::Client,
        base_url: &str,
        token: Option<&str>,
    ) -> std::result::Result<Version, Reason> {
        let mut request = http.get(format!("{base_url}/api/version"));

        if let Some(token) = token {
            request = request.bearer_auth(token);
        }

        let response = request.send().await.map_err(transport_reason)?;

        match response.status().as_u16() {
            200 => {
                let body = response.text().await.map_err(|_| Reason::BadResponse)?;
                let raw = body.trim();

                if raw.is_empty() {
                    return Err(Reason::BadResponse);
                }

                Ok(Version::new(raw))
            }
            401 => Err(Reason::Unauthorized),
            403 => Err(Reason::Forbidden),
            404 => Err(Reason::NotFound),
            _ => Err(Reason::Upstream),
        }
    }

    async fn login(
        http: &reqwest::Client,
        base_url: &str,
        username: &str,
        password: &str,
    ) -> std::result::Result<Option<String>, Reason> {
        let response = http
            .post(format!("{base_url}/api/login"))
            .json(&json!({ "user": username, "password": password }))
            .send()
            .await
            .map_err(transport_reason)?;

        match response.status().as_u16() {
            200 => {
                let headers = response.headers().clone();
                let body = response.text().await.unwrap_or_default();

                Ok(token_from_headers(&headers).or_else(|| token_from_body(&body)))
            }
            401 | 403 => Err(Reason::Unauthorized),
            404 | 405 => Ok(None),
            _ => Err(Reason::Upstream),
        }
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

    /// Older builds answer `POST /api/login` with a token in the body instead of a cookie.
    fn token_from_body(body: &str) -> Option<String> {
        let value: serde_json::Value = serde_json::from_str(body).ok()?;

        ["access_token", "token"].into_iter().find_map(|key| {
            value
                .get(key)?
                .as_str()
                .filter(|token| !token.is_empty())
                .map(str::to_owned)
        })
    }

    fn transport_reason(error: reqwest::Error) -> Reason {
        if error.is_timeout() {
            Reason::Timeout
        } else {
            Reason::Unreachable
        }
    }

    fn message(reason: Reason) -> &'static str {
        match reason {
            Reason::NoServer => "No server address was submitted.",
            Reason::InvalidConfig => "That address is not a usable http or https URL.",
            Reason::Unreachable => "The NVR could not be reached. Check the address and the network.",
            Reason::Timeout => "The NVR did not answer within the probe's time limit.",
            Reason::Unauthorized => {
                "Frigate refused the request. Check the username and password, or leave them empty when auth is off."
            }
            Reason::Forbidden => "Frigate accepted the connection but refused this user (403).",
            Reason::NotFound => "This Frigate build does not serve /api/version.",
            Reason::Upstream => "Frigate answered with an unexpected status.",
            Reason::BadResponse => "Frigate answered, but not with a version string.",
        }
    }
}

pub mod cameras {
    use super::*;

    #[laravel::input]
    #[validate(authenticated)]
    pub struct UpdateCamera {
        #[validate(max_length(120))]
        pub friendly_name: Option<String>,
        pub enabled: Option<bool>,
    }

    /// `POST /settings/cameras/{camera}` — the local display name and visibility. Live and the event
    /// filters read `cameras`, so both pick the change up on their next render.
    pub async fn update(
        Params(camera): Params<String>,
        Authenticated(user): Authenticated<User>,
        input: ValidRequest<UpdateCamera>,
    ) -> laravel::Result<Redirect> {
        let (form, request) = input.into_parts();

        let Some(mut row) = Camera::query().filter(Camera::name.eq(camera.as_str())).first().await? else {
            return Err(laravel::abort(404));
        };

        let friendly_name = form
            .friendly_name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned);

        update!(row {
            friendly_name: friendly_name,
            enabled: form.enabled.unwrap_or(row.enabled),
        })
        .await?;

        audit(&request, &user, "settings.camera.update");

        let name = row.friendly_name.as_deref().unwrap_or(&row.name);
        let status = if row.enabled {
            format!("{name} is shown in events and live.")
        } else {
            format!("{name} is hidden from events and live.")
        };

        Ok(Redirect::to("/settings").with("status", status))
    }
}

pub mod cache {
    use super::*;

    #[laravel::input]
    #[validate(authenticated)]
    pub struct UpdateCache {
        #[validate(required, min_value(7), max_value(3650))]
        pub retention_days: u32,
    }

    /// Metadata only: the cached event rows expire, the recordings stay on the Frigate host.
    pub async fn update(
        Authenticated(user): Authenticated<User>,
        input: ValidRequest<UpdateCache>,
    ) -> laravel::Result<Redirect> {
        let (form, request) = input.into_parts();
        let days = setting::clamp_retention(form.retention_days);

        Setting::put(setting::RETENTION_KEY, &days).await?;
        audit(&request, &user, "settings.cache.update");

        Ok(Redirect::to("/settings").with(
            "status",
            format!("Cache retention saved: {days} days of event metadata. Recordings stay on Frigate."),
        ))
    }
}

pub mod sync_runs {
    use super::*;

    /// `POST /settings/sync` — one cycle now, with the same code path the tick runs.
    ///
    /// The cycle's own state is in the shared health map, so the page's status block (and the shell
    /// banner) update from the same source instead of a second, invented one.
    pub async fn store(Authenticated(user): Authenticated<User>, request: Request) -> laravel::Result<Redirect> {
        let outcome = tokio::time::timeout(SYNC_BUDGET, worker::run_cycle()).await;

        audit(&request, &user, "settings.sync.run");

        let status = match outcome {
            Err(_) => "The manual sync is still running; the status above updates when it finishes.".to_owned(),
            Ok(Err(error)) => {
                tracing::warn!(%error, "a manual sync cycle could not run");

                "The manual sync could not start. See the status above and the application log.".to_owned()
            }
            Ok(Ok(())) => match worker::active_servers().await?.as_slice() {
                [] => "No Frigate server is configured, so there is nothing to sync.".to_owned(),
                servers => {
                    let reports = state::Health::shared().snapshot();

                    match reports.first() {
                        Some(report) if report.ok => {
                            format!(
                                "Sync finished for {} server(s): {} row(s) in {} ms.",
                                servers.len(),
                                report.last_rows,
                                report.last_duration_ms
                            )
                        }
                        Some(_) => "The sync cycle finished with an error. See the status above.".to_owned(),
                        None => "The sync cycle finished; the worker has not reported a status yet.".to_owned(),
                    }
                }
            },
        };

        Ok(Redirect::to("/settings").with("status", status))
    }
}

/// Settings changes go to the structured log with who, what and from where; values and credentials
/// are deliberately absent.
fn audit(request: &Request, user: &User, action: &str) {
    tracing::info!(
        user_id = user.id,
        ip = %request.ip(),
        action,
        "settings changed"
    );
}
