//! Pooled HTTP client for Frigate 0.18.
//!
//! One `reqwest::Client` is built once per process (cheap to clone, shares the connection
//! pool) with a 3 s connect timeout, a 15 s total timeout and keep-alive. Requests retry
//! only on 5xx and timeouts — never on 4xx — with exponential backoff plus jitter.
//!
//! # Recording coverage
//!
//! `GET /api/{camera}/recordings/coverage?timelines=true` is documented for 0.18 but is
//! absent from the live 0.18.4 build (`cogealac.nvr`, verified: HTTP 404 and not listed in
//! `/api/openapi.json`). Rather than fail the whole page, [`FrigateClient::coverage`]
//! probes the endpoint once, remembers the answer in [`FrigateClient::supports_coverage`]
//! and returns `Ok(None)` for "this build does not expose coverage". The player derives the
//! same timeline from `/{camera}/recordings` plus the HLS playlist's `#EXTINF` durations
//! (see `crate::player`); this client only reports the capability and fetches the pieces.
//!
//! Pinned VOD ranges (`/vod/{camera}/main/start/...`) are probed the same way: 0.18.4 answers
//! 404 there too, so [`FrigateClient::vod_playlist_pinned`] returns `Ok(None)` and the caller
//! falls back to the unpinned route without re-probing on every request.

use std::fmt;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::header::{AUTHORIZATION, COOKIE, HeaderValue};
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::de::DeserializeOwned;

use crate::frigate::error::Error;
use crate::frigate::models::{
    Coverage, Event, EventContext, EventList, FrigateConfig, Go2rtcStream, RecordingSegment, TimeRange, Version,
    VodMapping,
};
use crate::telemetry::{correlation, metrics, redaction::Secret};

const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const DEFAULT_RETRY_BASE_DELAY: Duration = Duration::from_millis(100);
const MAX_RETRIES_ALLOWED: u32 = 2;
const MAX_POOL_IDLE_PER_HOST: usize = 8;
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const TCP_KEEPALIVE: Duration = Duration::from_secs(60);
const EVENTS_MAX_LIMIT: u32 = 1_000;

const COVERAGE_SUPPORT_UNKNOWN: u8 = 0;
const COVERAGE_SUPPORT_YES: u8 = 1;
const COVERAGE_SUPPORT_NO: u8 = 2;

const PINNED_VOD_SUPPORT_UNKNOWN: u8 = 0;
const PINNED_VOD_SUPPORT_YES: u8 = 1;
const PINNED_VOD_SUPPORT_NO: u8 = 2;

/// Sorting accepted by `GET /api/events`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventSort {
    DateAsc,
    DateDesc,
    ScoreAsc,
    ScoreDesc,
    SpeedAsc,
    SpeedDesc,
}

impl EventSort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DateAsc => "date_asc",
            Self::DateDesc => "date_desc",
            Self::ScoreAsc => "score_asc",
            Self::ScoreDesc => "score_desc",
            Self::SpeedAsc => "speed_asc",
            Self::SpeedDesc => "speed_desc",
        }
    }
}

impl fmt::Display for EventSort {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Filters for `GET /api/events`.
///
/// Every parameter is optional and forwarded verbatim: the client never injects a hidden
/// default, because Frigate's defaults (100 rows, `sort=date_desc`, UTC timezone) belong to
/// Frigate and callers must be able to distinguish "unset" from "explicitly default".
/// `include_thumbnails` is deprecated upstream and deliberately not exposed.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EventQuery {
    pub cameras: Vec<String>,
    pub labels: Vec<String>,
    pub zones: Vec<String>,
    pub sub_labels: Vec<String>,
    pub after: Option<f64>,
    pub before: Option<f64>,
    /// Row count, 1..=1000. `None` leaves Frigate's own default in place.
    pub limit: Option<u32>,
    pub offset: Option<u32>,
    pub has_clip: Option<bool>,
    pub has_snapshot: Option<bool>,
    pub in_progress: Option<bool>,
    pub min_score: Option<f64>,
    pub max_score: Option<f64>,
    pub min_speed: Option<f64>,
    pub max_speed: Option<f64>,
    pub min_length: Option<f64>,
    pub max_length: Option<f64>,
    /// `HH:MM,HH:MM`, interpreted in `timezone`.
    pub time_range: Option<String>,
    pub timezone: Option<String>,
    pub sort: Option<EventSort>,
    pub event_id: Option<String>,
}

impl EventQuery {
    /// Validates and renders the query string pairs, in a stable order.
    pub fn to_pairs(&self) -> Result<Vec<(&'static str, String)>, Error> {
        self.validate()?;

        let mut pairs = Vec::new();
        push_list(&mut pairs, "cameras", &self.cameras);
        push_list(&mut pairs, "labels", &self.labels);
        push_list(&mut pairs, "zones", &self.zones);
        push_list(&mut pairs, "sub_labels", &self.sub_labels);
        push_number(&mut pairs, "after", self.after);
        push_number(&mut pairs, "before", self.before);
        push_number(&mut pairs, "limit", self.limit.map(f64::from));
        push_number(&mut pairs, "offset", self.offset.map(f64::from));
        push_flag(&mut pairs, "has_clip", self.has_clip);
        push_flag(&mut pairs, "has_snapshot", self.has_snapshot);
        push_flag(&mut pairs, "in_progress", self.in_progress);
        push_number(&mut pairs, "min_score", self.min_score);
        push_number(&mut pairs, "max_score", self.max_score);
        push_number(&mut pairs, "min_speed", self.min_speed);
        push_number(&mut pairs, "max_speed", self.max_speed);
        push_number(&mut pairs, "min_length", self.min_length);
        push_number(&mut pairs, "max_length", self.max_length);

        if let Some(range) = &self.time_range {
            pairs.push(("time_range", range.clone()));
        }

        if let Some(timezone) = &self.timezone {
            pairs.push(("timezone", timezone.clone()));
        }

        if let Some(sort) = self.sort {
            pairs.push(("sort", sort.as_str().to_owned()));
        }

        if let Some(event_id) = &self.event_id {
            pairs.push(("event_id", event_id.clone()));
        }

        Ok(pairs)
    }

    fn validate(&self) -> Result<(), Error> {
        validate_list(&self.cameras, "cameras")?;
        validate_list(&self.labels, "labels")?;
        validate_list(&self.zones, "zones")?;
        validate_list(&self.sub_labels, "sub_labels")?;

        if let Some(limit) = self.limit
            && (limit == 0 || limit > EVENTS_MAX_LIMIT)
        {
            return Err(Error::Invalid(format!(
                "limit must be between 1 and {EVENTS_MAX_LIMIT}, got {limit}"
            )));
        }

        validate_window(self.after, self.before, "after", "before")?;
        validate_number(self.after, "after")?;
        validate_number(self.before, "before")?;
        validate_range(self.min_score, self.max_score, "min_score", "max_score")?;
        validate_range(self.min_speed, self.max_speed, "min_speed", "max_speed")?;
        validate_range(self.min_length, self.max_length, "min_length", "max_length")?;

        if let Some(range) = &self.time_range {
            validate_time_range(range)?;
        }

        if let Some(timezone) = &self.timezone
            && timezone.trim().is_empty()
        {
            return Err(Error::Invalid("timezone must not be empty".to_owned()));
        }

        if let Some(event_id) = &self.event_id {
            validate_token(event_id, "event_id")?;
        }

        Ok(())
    }
}

/// An image Frigate rendered for an event, with the type it was served as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventImage {
    pub content_type: String,
    pub bytes: Vec<u8>,
}

/// Client construction options. Defaults are the production timeouts; tests shorten them.
#[derive(Clone, Debug)]
pub struct ClientConfig {
    base_url: String,
    auth: Auth,
    connect_timeout: Duration,
    request_timeout: Duration,
    max_retries: u32,
    retry_base_delay: Duration,
}

impl ClientConfig {
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            auth: Auth::default(),
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
            max_retries: MAX_RETRIES_ALLOWED,
            retry_base_delay: DEFAULT_RETRY_BASE_DELAY,
        }
    }

    /// Bearer token; an empty token leaves authentication off (the default for local
    /// Frigate installs without `auth.enabled`).
    pub fn with_token(self, token: impl Into<String>) -> Result<Self, Error> {
        let token = token.into();

        if token.trim().is_empty() {
            return Ok(self);
        }

        let mut value = HeaderValue::from_str(&format!("Bearer {}", token.trim()))
            .map_err(|_| Error::Invalid("the Frigate token is not a valid header value".to_owned()))?;

        value.set_sensitive(true);

        Ok(Self {
            auth: Auth {
                bearer: Some(value),
                cookie: self.auth.cookie,
            },
            ..self
        })
    }

    /// Full `Cookie` header, e.g. `frigate_token=<jwt>`. Validated here so a bad value can
    /// never panic mid-request.
    pub fn with_cookie(self, cookie: impl Into<String>) -> Result<Self, Error> {
        let cookie = cookie.into();

        if cookie.trim().is_empty() {
            return Ok(self);
        }

        let mut value = HeaderValue::from_str(cookie.trim())
            .map_err(|_| Error::Invalid("the Frigate cookie is not a valid header value".to_owned()))?;

        value.set_sensitive(true);

        Ok(Self {
            auth: Auth {
                bearer: self.auth.bearer,
                cookie: Some(value),
            },
            ..self
        })
    }

    pub fn with_timeouts(mut self, connect: Duration, total: Duration) -> Self {
        self.connect_timeout = connect;
        self.request_timeout = total;
        self
    }

    /// Retries are capped at 2 by contract. A smaller `base_delay` keeps tests fast.
    pub fn with_retries(mut self, max_retries: u32, base_delay: Duration) -> Self {
        self.max_retries = max_retries.min(MAX_RETRIES_ALLOWED);
        self.retry_base_delay = base_delay;
        self
    }
}

#[derive(Clone, Default)]
struct Auth {
    bearer: Option<HeaderValue>,
    cookie: Option<HeaderValue>,
}

impl Auth {
    fn is_enabled(&self) -> bool {
        self.bearer.is_some() || self.cookie.is_some()
    }

    fn apply(&self, request: RequestBuilder) -> RequestBuilder {
        let request = match &self.bearer {
            Some(token) => request.header(AUTHORIZATION, token.clone()),
            None => request,
        };

        match &self.cookie {
            Some(cookie) => request.header(COOKIE, cookie.clone()),
            None => request,
        }
    }
}

// Never let a credential reach a log line through `{:?}`.
impl fmt::Debug for Auth {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Auth")
            .field("bearer", &self.bearer.as_ref().map(|_| Secret))
            .field("cookie", &self.cookie.as_ref().map(|_| Secret))
            .finish()
    }
}

/// The typed Frigate client. Cloning is cheap and shares the connection pool and the
/// capability cache.
#[derive(Clone)]
pub struct FrigateClient {
    http: Client,
    base_url: String,
    auth: Auth,
    max_retries: u32,
    retry_base_delay: Duration,
    coverage_support: Arc<AtomicU8>,
    pinned_vod_support: Arc<AtomicU8>,
}

impl fmt::Debug for FrigateClient {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("FrigateClient")
            .field("base_url", &self.base_url)
            .field("auth", &self.auth)
            .field("max_retries", &self.max_retries)
            .finish_non_exhaustive()
    }
}

impl FrigateClient {
    pub fn new(config: ClientConfig) -> Result<Self, Error> {
        let base_url = normalise_base_url(&config.base_url)?;

        let http = Client::builder()
            .connect_timeout(config.connect_timeout)
            .timeout(config.request_timeout)
            .pool_idle_timeout(POOL_IDLE_TIMEOUT)
            .pool_max_idle_per_host(MAX_POOL_IDLE_PER_HOST)
            .tcp_keepalive(TCP_KEEPALIVE)
            .user_agent(concat!("frigate-monitor/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| Error::Network(format!("could not build the HTTP client: {error}")))?;

        Ok(Self {
            http,
            base_url,
            auth: config.auth,
            max_retries: config.max_retries,
            retry_base_delay: config.retry_base_delay,
            coverage_support: Arc::new(AtomicU8::new(COVERAGE_SUPPORT_UNKNOWN)),
            pinned_vod_support: Arc::new(AtomicU8::new(PINNED_VOD_SUPPORT_UNKNOWN)),
        })
    }

    /// Builds the client from `FRIGATE_URL`, `FRIGATE_TOKEN` and `FRIGATE_COOKIE`.
    ///
    /// Authentication is off when both token and cookie are empty, which is how a local
    /// Frigate without `auth.enabled` behaves.
    pub fn from_env() -> Result<Self, Error> {
        let base_url =
            env_non_empty("FRIGATE_URL").ok_or_else(|| Error::Invalid("FRIGATE_URL is not set".to_owned()))?;
        let mut config = ClientConfig::new(base_url);

        if let Some(token) = env_non_empty("FRIGATE_TOKEN") {
            config = config.with_token(token)?;
        }

        if let Some(cookie) = env_non_empty("FRIGATE_COOKIE") {
            config = config.with_cookie(cookie)?;
        }

        Self::new(config)
    }

    /// Base URL without a trailing slash, as configured.
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn auth_enabled(&self) -> bool {
        self.auth.is_enabled()
    }

    /// `Some(true)`/`Some(false)` after a coverage probe, `None` before the first call.
    ///
    /// `Some(false)` means this Frigate build answers 404 for the documented coverage
    /// route, so timelines must come from the `/api/vod/...` mapping (PBI 014).
    pub fn supports_coverage(&self) -> Option<bool> {
        match self.coverage_support.load(Ordering::Relaxed) {
            COVERAGE_SUPPORT_YES => Some(true),
            COVERAGE_SUPPORT_NO => Some(false),
            _ => None,
        }
    }

    /// `GET /api/version`. The body is plain text, not JSON.
    pub async fn version(&self) -> Result<Version, Error> {
        let url = self.url("/api/version");
        let response = self.execute("/api/version", || self.http.get(&url)).await?;
        let body = response.text().await.map_err(decode_transport_error)?;
        let raw = body.trim();

        if raw.is_empty() {
            return Err(Error::Decode("empty /api/version response".to_owned()));
        }

        Ok(Version::new(raw))
    }

    /// `GET /api/events` with explicit filters.
    pub async fn events(&self, query: &EventQuery) -> Result<EventList, Error> {
        let pairs = query.to_pairs()?;
        self.get_json("/api/events", &pairs).await
    }

    /// `GET /api/events/{id}` — the full row, including detector/model metadata.
    pub async fn event(&self, id: &str) -> Result<Event, Error> {
        let id = path_segment(id, "event id")?;
        self.get_json(&format!("/api/events/{id}"), &[]).await
    }

    /// A picture of the event for places that cannot send the Frigate cookie, such as a push
    /// notification: the annotated snapshot, or the thumbnail when the event has none yet.
    pub async fn event_image(&self, id: &str) -> Result<EventImage, Error> {
        let id = path_segment(id, "event id")?;

        match self
            .get_bytes(
                &format!("/api/events/{id}/snapshot.jpg"),
                &[("bbox", "1".into()), ("height", "480".into())],
            )
            .await
        {
            Err(Error::NotFound | Error::Upstream(_)) => {
                self.get_bytes(&format!("/api/events/{id}/thumbnail.webp"), &[]).await
            }
            result => result,
        }
    }

    /// Previous/current/next event on the same camera.
    ///
    /// Composed from three calls because 0.18 exposes no context route; the extra round
    /// trips are worth keeping the neighbour rule (strict `start_time` bounds, same camera)
    /// in one place.
    pub async fn event_context(&self, id: &str) -> Result<EventContext, Error> {
        let event = self.event(id).await?;

        let previous = self
            .events(&EventQuery {
                cameras: vec![event.camera.clone()],
                before: Some(event.start_time),
                limit: Some(1),
                sort: Some(EventSort::DateDesc),
                ..EventQuery::default()
            })
            .await?
            .into_iter()
            .next();

        let next = self
            .events(&EventQuery {
                cameras: vec![event.camera.clone()],
                after: Some(event.start_time),
                limit: Some(1),
                sort: Some(EventSort::DateAsc),
                ..EventQuery::default()
            })
            .await?
            .into_iter()
            .next();

        let merged_range = merged_range(&event, previous.as_ref(), next.as_ref());

        Ok(EventContext {
            event,
            previous,
            next,
            merged_range,
        })
    }

    /// Recording coverage with the exact manifest timeline.
    ///
    /// Returns `Ok(None)` when the build answers 404 for the route (see the module docs);
    /// any 5xx/timeout still surfaces as an error. The capability answer is cached, so the
    /// probe happens at most once per client.
    pub async fn coverage(
        &self,
        camera: &str,
        after: f64,
        before: f64,
        timelines: bool,
    ) -> Result<Option<Coverage>, Error> {
        let camera = path_segment(camera, "camera")?;
        validate_window(Some(after), Some(before), "after", "before")?;

        // A build that already refused the route will keep refusing it; don't probe on
        // every timeline request. Restart (or a new client) re-probes after an upgrade.
        if self.supports_coverage() == Some(false) {
            return Ok(None);
        }

        let query = vec![
            ("after", number_param(after)),
            ("before", number_param(before)),
            ("timelines", flag_param(timelines)),
        ];

        match self
            .get_json::<Coverage>(&format!("/api/{camera}/recordings/coverage"), &query)
            .await
        {
            Ok(coverage) => {
                self.coverage_support.store(COVERAGE_SUPPORT_YES, Ordering::Relaxed);
                Ok(Some(coverage))
            }
            Err(Error::NotFound) => {
                self.coverage_support.store(COVERAGE_SUPPORT_NO, Ordering::Relaxed);
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    /// `GET /api/vod/{camera}/start/{s}/end/{e}` — nginx-vod mapping JSON, not a playlist.
    pub async fn vod_mapping(&self, camera: &str, start: f64, end: f64) -> Result<VodMapping, Error> {
        let camera = path_segment(camera, "camera")?;
        validate_window(Some(start), Some(end), "start", "end")?;

        let path = format!(
            "/api/vod/{camera}/start/{}/end/{}",
            number_param(start),
            number_param(end)
        );

        self.get_json(&path, &[]).await
    }

    /// `GET /api/{camera}/recordings?after=&before=` — recording segments overlapping the window.
    ///
    /// The list is the only reliable timeline source on 0.18.4. Segments overlap by a few hundred
    /// milliseconds at file boundaries and may include one segment that starts after `before`, so
    /// callers must filter on `start_time < before && end_time > after`.
    pub async fn recordings(&self, camera: &str, after: f64, before: f64) -> Result<Vec<RecordingSegment>, Error> {
        let camera = path_segment(camera, "camera")?;
        validate_window(Some(after), Some(before), "after", "before")?;

        let query = vec![("after", number_param(after)), ("before", number_param(before))];

        self.get_json(&format!("/api/{camera}/recordings"), &query).await
    }

    /// `GET /vod/...` — an HLS master or media playlist as text.
    ///
    /// Playlists live at the root `/vod/`, never under `/api/vod/`. The path is fetched from the
    /// configured Frigate base URL; handlers expose the `/frigate/vod/...` proxy path instead.
    pub async fn vod_playlist(&self, path: &str) -> Result<String, Error> {
        let path = vod_path(path)?;
        let url = self.url(path);
        let response = self.execute(path, || self.http.get(&url)).await?;

        response.text().await.map_err(decode_transport_error)
    }

    /// `GET /vod/...` for a pinned stream route, probing the capability once.
    ///
    /// 0.18.4 answers 404 for `/vod/{camera}/main/start/...` even though the documented route
    /// exists (verified against the live build). `Ok(None)` means "this build does not serve it";
    /// later calls skip the probe. Any other error still surfaces.
    pub async fn vod_playlist_pinned(&self, path: &str) -> Result<Option<String>, Error> {
        if self.supports_pinned_vod() == Some(false) {
            return Ok(None);
        }

        match self.vod_playlist(path).await {
            Ok(playlist) => {
                self.pinned_vod_support.store(PINNED_VOD_SUPPORT_YES, Ordering::Relaxed);
                Ok(Some(playlist))
            }
            Err(Error::NotFound) => {
                self.pinned_vod_support.store(PINNED_VOD_SUPPORT_NO, Ordering::Relaxed);
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    /// `Some(true)`/`Some(false)` after a pinned-VOD probe, `None` before the first call.
    pub fn supports_pinned_vod(&self) -> Option<bool> {
        match self.pinned_vod_support.load(Ordering::Relaxed) {
            PINNED_VOD_SUPPORT_YES => Some(true),
            PINNED_VOD_SUPPORT_NO => Some(false),
            _ => None,
        }
    }

    /// `GET /api/config` — cameras, zones, labels and everything else.
    pub async fn config(&self) -> Result<FrigateConfig, Error> {
        self.get_json("/api/config", &[]).await
    }

    /// `GET /api/go2rtc/streams`, keyed by stream name.
    pub async fn go2rtc_streams(&self) -> Result<std::collections::BTreeMap<String, Go2rtcStream>, Error> {
        self.get_json("/api/go2rtc/streams", &[]).await
    }

    async fn get_json<T>(&self, path: &str, query: &[(&str, String)]) -> Result<T, Error>
    where
        T: DeserializeOwned,
    {
        let url = self.url(path);

        let response = self
            .execute(path, || {
                let request = self.http.get(&url);

                if query.is_empty() {
                    request
                } else {
                    request.query(query)
                }
            })
            .await?;

        response
            .json::<T>()
            .await
            .map_err(|error| Error::Decode(error.to_string()))
    }

    async fn get_bytes(&self, path: &str, query: &[(&str, String)]) -> Result<EventImage, Error> {
        let url = self.url(path);

        let response = self
            .execute(path, || {
                let request = self.http.get(&url);

                if query.is_empty() {
                    request
                } else {
                    request.query(query)
                }
            })
            .await?;

        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_owned();
        let bytes = response.bytes().await.map_err(decode_transport_error)?.to_vec();

        Ok(EventImage { content_type, bytes })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    /// Sends a request, retrying 5xx and timeouts with exponential backoff plus jitter.
    ///
    /// One logical call is one measurement: the retries inside it are not separate series, so a
    /// flaky upstream shows up as a long duration plus a non-`ok` outcome rather than a burst.
    async fn execute(&self, path: &str, build: impl Fn() -> RequestBuilder) -> Result<Response, Error> {
        let started = Instant::now();
        let result = self.send_with_retries(&build).await;

        let outcome = match &result {
            Ok(_) => "ok",
            Err(error) => error.kind(),
        };

        metrics::upstream_request(metrics::upstream_label(path), outcome, started.elapsed());

        if let Err(error) = &result {
            metrics::error(&format!("frigate_{}", error.kind()));
        }

        result
    }

    async fn send_with_retries(&self, build: &impl Fn() -> RequestBuilder) -> Result<Response, Error> {
        let mut retries = 0;

        loop {
            let request = self.auth.apply(build());
            let request = match correlation::current() {
                Some(id) => request.header(correlation::HEADER, id.as_ref()),
                None => request,
            };

            match request.send().await {
                Ok(response) => match response.status() {
                    StatusCode::UNAUTHORIZED => return Err(Error::Unauthorized),
                    StatusCode::FORBIDDEN => return Err(Error::Forbidden),
                    StatusCode::NOT_FOUND => return Err(Error::NotFound),
                    status if status.is_server_error() => {
                        if retries < self.max_retries {
                            tokio::time::sleep(self.backoff(retries)).await;
                            retries += 1;
                            continue;
                        }

                        return Err(Error::Upstream(status.as_u16()));
                    }
                    status if status.is_success() => return Ok(response),
                    status => return Err(Error::Upstream(status.as_u16())),
                },
                Err(error) if error.is_timeout() => {
                    if retries < self.max_retries {
                        tokio::time::sleep(self.backoff(retries)).await;
                        retries += 1;
                        continue;
                    }

                    return Err(Error::Timeout);
                }
                Err(error) => return Err(Error::Network(error.to_string())),
            }
        }
    }

    fn backoff(&self, retry: u32) -> Duration {
        let base = self.retry_base_delay.as_millis().max(1) as u64;
        let exponential = base.saturating_mul(1 << retry.min(16));

        Duration::from_millis(exponential + jitter(exponential))
    }
}

/// A client built once from the environment, for handlers that have no container binding
/// yet. The worker from PBI 022 should receive an owned clone instead.
pub fn shared() -> Result<&'static FrigateClient, &'static Error> {
    static SHARED: OnceLock<Result<FrigateClient, Error>> = OnceLock::new();

    match SHARED.get_or_init(FrigateClient::from_env) {
        Ok(client) => Ok(client),
        Err(error) => Err(error),
    }
}

/// HLS playlists and segments live at the root `/vod/`, never under `/api/vod/`.
/// `FRIGATE_VOD_BASE` overrides the derived base during the direct-connection spike.
pub fn vod_base_url(frigate_base_url: &str) -> String {
    match env_non_empty("FRIGATE_VOD_BASE") {
        Some(base) => base.trim_end_matches('/').to_owned(),
        None => format!("{}/vod", frigate_base_url.trim_end_matches('/')),
    }
}

pub fn vod_url(vod_base_url: &str, event_id: &str) -> String {
    format!("{}/event/{event_id}/master.m3u8", vod_base_url.trim_end_matches('/'))
}

fn normalise_base_url(raw: &str) -> Result<String, Error> {
    let trimmed = raw.trim().trim_end_matches('/');

    if trimmed.is_empty() {
        return Err(Error::Invalid("FRIGATE_URL is empty".to_owned()));
    }

    let url =
        reqwest::Url::parse(trimmed).map_err(|error| Error::Invalid(format!("FRIGATE_URL is not a URL: {error}")))?;

    if !matches!(url.scheme(), "http" | "https") {
        return Err(Error::Invalid("FRIGATE_URL must use http or https".to_owned()));
    }

    Ok(trimmed.to_owned())
}

/// Accepts only root `/vod/` paths, so a caller cannot turn the playlist fetch into an
/// arbitrary upstream request.
fn vod_path(path: &str) -> Result<&str, Error> {
    let valid = path.starts_with("/vod/")
        && !path.contains("..")
        && !path.contains(' ')
        && path.chars().all(|character| !character.is_control());

    if !valid {
        return Err(Error::Invalid(format!(
            "vod path must start with /vod/ and contain no traversal, got {path:?}"
        )));
    }

    Ok(path)
}

fn env_non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn path_segment(value: &str, what: &str) -> Result<String, Error> {
    let valid = !value.is_empty()
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'));

    if !valid {
        return Err(Error::Invalid(format!(
            "{what} may only contain ASCII letters, digits, '-', '_' and '.', got {value:?}"
        )));
    }

    Ok(value.to_owned())
}

fn number_param(value: f64) -> String {
    let text = value.to_string();

    // Keep huge values out of exponent notation, which Frigate's parser rejects.
    if text.contains(['e', 'E']) {
        format!("{value:.6}")
    } else {
        text
    }
}

fn flag_param(value: bool) -> String {
    if value { "1".to_owned() } else { "0".to_owned() }
}

fn validate_list(values: &[String], field: &str) -> Result<(), Error> {
    for value in values {
        validate_token(value, field)?;
    }

    Ok(())
}

fn validate_token(value: &str, field: &str) -> Result<(), Error> {
    let trimmed = value.trim();

    if trimmed.is_empty() {
        return Err(Error::Invalid(format!("{field} contains an empty value")));
    }

    let forbidden = trimmed.contains(',')
        || trimmed
            .chars()
            .any(|character| character.is_control() || matches!(character, '/' | '?' | '#' | '&'));

    if forbidden {
        return Err(Error::Invalid(format!(
            "{field} value {trimmed:?} contains characters Frigate would misparse"
        )));
    }

    Ok(())
}

fn validate_number(value: Option<f64>, field: &str) -> Result<(), Error> {
    if let Some(value) = value
        && !value.is_finite()
    {
        return Err(Error::Invalid(format!("{field} must be a finite number")));
    }

    Ok(())
}

fn validate_window(lower: Option<f64>, upper: Option<f64>, lower_field: &str, upper_field: &str) -> Result<(), Error> {
    validate_number(lower, lower_field)?;
    validate_number(upper, upper_field)?;

    if let (Some(lower), Some(upper)) = (lower, upper)
        && lower >= upper
    {
        return Err(Error::Invalid(format!(
            "{lower_field} must be lower than {upper_field}, got {lower} >= {upper}"
        )));
    }

    Ok(())
}

fn validate_range(lower: Option<f64>, upper: Option<f64>, lower_field: &str, upper_field: &str) -> Result<(), Error> {
    validate_number(lower, lower_field)?;
    validate_number(upper, upper_field)?;

    if let (Some(lower), Some(upper)) = (lower, upper)
        && lower > upper
    {
        return Err(Error::Invalid(format!(
            "{lower_field} must not exceed {upper_field}, got {lower} > {upper}"
        )));
    }

    Ok(())
}

fn validate_time_range(range: &str) -> Result<(), Error> {
    let (start, end) = range
        .split_once(',')
        .ok_or_else(|| Error::Invalid(format!("time_range must be HH:MM,HH:MM, got {range:?}")))?;

    if end.contains(',') {
        return Err(Error::Invalid(format!("time_range must be HH:MM,HH:MM, got {range:?}")));
    }

    for value in [start.trim(), end.trim()] {
        let (hours, minutes) = value
            .split_once(':')
            .ok_or_else(|| Error::Invalid(format!("time_range must be HH:MM,HH:MM, got {range:?}")))?;

        if hours.len() != 2
            || minutes.len() != 2
            || !hours.chars().all(|c| c.is_ascii_digit())
            || !minutes.chars().all(|c| c.is_ascii_digit())
        {
            return Err(Error::Invalid(format!("time_range must be HH:MM,HH:MM, got {range:?}")));
        }

        let hours: u8 = hours
            .parse()
            .map_err(|_| Error::Invalid(format!("invalid time_range hour in {range:?}")))?;
        let minutes: u8 = minutes
            .parse()
            .map_err(|_| Error::Invalid(format!("invalid time_range minute in {range:?}")))?;

        if minutes > 59 || hours > 24 || (hours == 24 && minutes != 0) {
            return Err(Error::Invalid(format!("time_range is out of range: {range:?}")));
        }
    }

    Ok(())
}

fn push_list(pairs: &mut Vec<(&'static str, String)>, key: &'static str, values: &[String]) {
    if !values.is_empty() {
        pairs.push((key, values.join(",")));
    }
}

fn push_number(pairs: &mut Vec<(&'static str, String)>, key: &'static str, value: Option<f64>) {
    if let Some(value) = value {
        pairs.push((key, number_param(value)));
    }
}

fn push_flag(pairs: &mut Vec<(&'static str, String)>, key: &'static str, value: Option<bool>) {
    if let Some(value) = value {
        pairs.push((key, flag_param(value)));
    }
}

fn merged_range(event: &Event, previous: Option<&Event>, next: Option<&Event>) -> Option<TimeRange> {
    let start = previous.map_or(event.start_time, |previous| previous.start_time.min(event.start_time));
    let participants = [Some(event), previous, next];

    let end = if participants.iter().flatten().any(|event| event.end_time.is_none()) {
        None
    } else {
        participants
            .iter()
            .flatten()
            .filter_map(|event| event.end_time)
            .reduce(f64::max)
    };

    Some(TimeRange { start, end })
}

fn decode_transport_error(error: reqwest::Error) -> Error {
    if error.is_timeout() {
        Error::Timeout
    } else {
        Error::Network(error.to_string())
    }
}

/// Cheap, dependency-free jitter: mix the current nanosecond counter into the delay.
fn jitter(bound_ms: u64) -> u64 {
    if bound_ms == 0 {
        return 0;
    }

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.subsec_nanos() as u64)
        .unwrap_or(0);
    let mixed = nanos ^ (nanos >> 13) ^ nanos.wrapping_mul(0x9E37_79B9_7F4A_7C15);

    mixed % (bound_ms + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_url_is_normalised_and_validated() {
        assert_eq!(
            normalise_base_url(" http://frigate.local:5000/ ").unwrap(),
            "http://frigate.local:5000"
        );
        assert!(normalise_base_url("").is_err());
        assert!(normalise_base_url("ftp://frigate.local").is_err());
    }

    #[test]
    fn path_segments_reject_traversal() {
        assert!(path_segment("1796379544.703305-lsyqwz", "event id").is_ok());
        assert!(path_segment("curte", "camera").is_ok());
        assert!(path_segment("../config", "event id").is_err());
        assert!(path_segment("a/b", "camera").is_err());
        assert!(path_segment("", "camera").is_err());
    }

    #[test]
    fn query_pairs_are_explicit_and_validated() {
        let query = EventQuery {
            cameras: vec!["curte".to_owned()],
            labels: vec!["person".to_owned()],
            limit: Some(50),
            offset: Some(0),
            has_clip: Some(true),
            sort: Some(EventSort::DateAsc),
            time_range: Some("00:00,24:00".to_owned()),
            ..EventQuery::default()
        };

        let pairs = query.to_pairs().unwrap();

        assert_eq!(
            pairs,
            vec![
                ("cameras", "curte".to_owned()),
                ("labels", "person".to_owned()),
                ("limit", "50".to_owned()),
                ("offset", "0".to_owned()),
                ("has_clip", "1".to_owned()),
                ("time_range", "00:00,24:00".to_owned()),
                ("sort", "date_asc".to_owned()),
            ]
        );

        assert_eq!(EventQuery::default().to_pairs().unwrap(), Vec::new());
    }

    #[test]
    fn query_rejects_contradictory_windows() {
        let query = EventQuery {
            after: Some(100.0),
            before: Some(100.0),
            ..EventQuery::default()
        };

        assert!(query.to_pairs().is_err());

        let query = EventQuery {
            limit: Some(0),
            ..EventQuery::default()
        };

        assert!(query.to_pairs().is_err());
    }

    #[test]
    fn time_ranges_must_be_well_formed() {
        assert!(validate_time_range("00:00,24:00").is_ok());
        assert!(validate_time_range("20:00,06:00").is_ok());
        assert!(validate_time_range("24:30,06:00").is_err());
        assert!(validate_time_range("0:00,24:00").is_err());
        assert!(validate_time_range("20:00").is_err());
        assert!(validate_time_range("20:00,06:00,07:00").is_err());
    }

    #[test]
    fn debug_output_redacts_credentials() {
        let config = ClientConfig::new("http://frigate.local:5000")
            .with_token("super-secret-token")
            .unwrap();
        let rendered = format!("{config:?}");

        assert!(!rendered.contains("super-secret-token"));
        assert!(rendered.contains("<redacted>"));
    }

    #[test]
    fn vod_urls_live_under_root_vod() {
        assert_eq!(
            vod_url("http://frigate.local:5000/vod", "1796379544.703305-lsyqwz"),
            "http://frigate.local:5000/vod/event/1796379544.703305-lsyqwz/master.m3u8"
        );
    }
}
