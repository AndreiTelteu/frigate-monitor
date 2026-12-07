//! Contract tests for the typed Frigate client.
//!
//! Fixtures under `tests/fixtures/frigate/` are real captures from Frigate
//! `0.18.4-e078001` at `http://cogealac.nvr:5000` (see the fixture README). The coverage
//! route does not exist on that build, so there is no coverage fixture: the degradation
//! path is tested instead.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use app::frigate::{ClientConfig, Error, EventQuery, EventSort, FrigateClient};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

const EVENTS_LIST: &str = include_str!("fixtures/frigate/events-list.json");
const EVENT: &str = include_str!("fixtures/frigate/event.json");
const VOD_MAPPING: &str = include_str!("fixtures/frigate/vod-mapping.json");
const CONFIG: &str = include_str!("fixtures/frigate/config.json");
const GO2RTC_STREAMS: &str = include_str!("fixtures/frigate/go2rtc-streams.json");
const VERSION: &str = include_str!("fixtures/frigate/version.txt");
const COVERAGE_404: &str = include_str!("fixtures/frigate/coverage-404.json");

fn client(server: &MockServer) -> FrigateClient {
    FrigateClient::new(
        ClientConfig::new(server.uri())
            .with_timeouts(Duration::from_secs(2), Duration::from_secs(3))
            .with_retries(2, Duration::from_millis(1)),
    )
    .unwrap()
}

fn json_response(body: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(body.as_bytes().to_vec(), "application/json")
}

#[tokio::test]
async fn events_list_parses_the_real_fixture() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .and(query_param("cameras", "curte"))
        .and(query_param("limit", "5"))
        .and(query_param("sort", "date_desc"))
        .respond_with(json_response(EVENTS_LIST))
        .mount(&server)
        .await;

    let events = client(&server)
        .events(&EventQuery {
            cameras: vec!["curte".to_owned()],
            limit: Some(5),
            sort: Some(EventSort::DateDesc),
            ..EventQuery::default()
        })
        .await
        .unwrap();

    assert_eq!(events.len(), 5);

    let event = &events[0];

    assert_eq!(event.id, "1796379544.703305-lsyqwz");
    assert_eq!(event.camera, "curte");
    assert_eq!(event.label, "person");
    assert!(event.has_clip && event.has_snapshot);
    assert!(!event.is_in_progress());

    // Unknown keys inside `data` survive the typed parse.
    let data = event.data.as_ref().expect("fixture has a data blob");

    assert!(data.bounding_box.as_ref().is_some_and(|b| b.len() == 4));
    assert!(data.extra.contains_key("type"));
    assert!(data.extra.contains_key("max_severity"));
}

#[tokio::test]
async fn event_detail_preserves_unknown_fields() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events/1796379544.703305-lsyqwz"))
        .respond_with(json_response(EVENT))
        .mount(&server)
        .await;

    let event = client(&server).event("1796379544.703305-lsyqwz").await.unwrap();

    assert_eq!(event.id, "1796379544.703305-lsyqwz");
    assert_eq!(
        event.extra.get("model_hash").and_then(|value| value.as_str()),
        Some("98fe92448cc56f7a39c82d9f8c0674bd")
    );
    assert_eq!(
        event.extra.get("detector_type").and_then(|value| value.as_str()),
        Some("openvino")
    );
}

#[tokio::test]
async fn vod_mapping_fixture_parses_the_playlist_timeline() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/vod/curte/start/1796379480/end/1796379660"))
        .respond_with(json_response(VOD_MAPPING))
        .mount(&server)
        .await;

    let mapping = client(&server)
        .vod_mapping("curte", 1796379480.0, 1796379660.0)
        .await
        .unwrap();

    assert!(mapping.cache);
    assert!(!mapping.discontinuity);
    assert_eq!(mapping.durations.len(), 19);
    assert!(mapping.total_duration_ms() > 0.0);
    assert_eq!(mapping.sequences.len(), 1);
    assert_eq!(mapping.sequences[0].clips[0].clip_from, Some(8457.0));
    assert_eq!(mapping.sequences[0].clips[0].key_frame_durations, vec![1665.0]);
}

#[tokio::test]
async fn config_fixture_exposes_cameras_and_keeps_the_rest() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/config"))
        .respond_with(json_response(CONFIG))
        .mount(&server)
        .await;

    let config = client(&server).config().await.unwrap();

    assert_eq!(config.version.as_deref(), Some("0.18-0"));
    assert_eq!(config.camera_names().collect::<Vec<_>>(), vec!["curte"]);

    let camera = &config.cameras["curte"];

    assert_eq!(camera.enabled, Some(true));
    assert_eq!(
        camera.objects.as_ref().map(|objects| objects.track.clone()),
        Some(vec!["person".to_owned()])
    );

    // The bulk of the config (model, record, ffmpeg, …) stays available as passthrough.
    assert!(config.extra.contains_key("model"));
    assert!(config.extra.contains_key("record"));
}

#[tokio::test]
async fn go2rtc_streams_fixture_parses_producers() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/go2rtc/streams"))
        .respond_with(json_response(GO2RTC_STREAMS))
        .mount(&server)
        .await;

    let streams = client(&server).go2rtc_streams().await.unwrap();
    let stream = &streams["curte"];

    assert!(!stream.producers.is_empty());
    assert_eq!(stream.producers[0].protocol.as_deref(), Some("rtsp+tcp"));
    assert!(
        stream.producers[0]
            .url
            .as_deref()
            .is_some_and(|url| url.starts_with("rtsp://"))
    );
}

#[tokio::test]
async fn version_is_plain_text_not_json() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/version"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(VERSION.as_bytes().to_vec(), "text/plain"))
        .mount(&server)
        .await;

    let version = client(&server).version().await.unwrap();

    assert_eq!(version.as_str(), "0.18.4-e078001");
    assert_eq!(version.major_minor().as_deref(), Some("0.18"));
    assert!(version.is_supported());
}

#[tokio::test]
async fn unauthorized_is_surfaced_for_the_auth_layer() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(ResponseTemplate::new(401))
        .mount(&server)
        .await;

    let error = client(&server).events(&EventQuery::default()).await.unwrap_err();

    assert_eq!(error, Error::Unauthorized);
}

#[tokio::test]
async fn forbidden_and_not_found_map_to_their_variants() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events/evt-1"))
        .respond_with(ResponseTemplate::new(403))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/api/events/evt-2"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    let client = client(&server);

    assert_eq!(client.event("evt-1").await.unwrap_err(), Error::Forbidden);
    assert_eq!(client.event("evt-2").await.unwrap_err(), Error::NotFound);
}

#[tokio::test]
async fn server_errors_are_retried_twice_then_reported() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(ResponseTemplate::new(500))
        .expect(3)
        .mount(&server)
        .await;

    let error = client(&server).events(&EventQuery::default()).await.unwrap_err();

    assert_eq!(error, Error::Upstream(500));
    server.verify().await;
}

#[tokio::test]
async fn client_errors_are_not_retried() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events/evt-1"))
        .respond_with(ResponseTemplate::new(404))
        .expect(1)
        .mount(&server)
        .await;

    let client = client(&server);

    assert_eq!(client.event("evt-1").await.unwrap_err(), Error::NotFound);
    server.verify().await;
}

#[tokio::test]
async fn server_error_is_recovered_by_a_retry() {
    let server = MockServer::start().await;
    let responder = FailThenSucceed::new(2, EVENTS_LIST);
    let calls = responder.calls.clone();

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(responder)
        .mount(&server)
        .await;

    let events = client(&server).events(&EventQuery::default()).await.unwrap();

    assert_eq!(events.len(), 5);
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn timeouts_are_typed() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_millis(300)))
        .mount(&server)
        .await;

    let client = FrigateClient::new(
        ClientConfig::new(server.uri())
            .with_timeouts(Duration::from_millis(100), Duration::from_millis(50))
            .with_retries(0, Duration::from_millis(1)),
    )
    .unwrap();

    assert_eq!(client.events(&EventQuery::default()).await.unwrap_err(), Error::Timeout);
}

#[tokio::test]
async fn malformed_json_is_a_decode_error() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .respond_with(json_response("{not json"))
        .mount(&server)
        .await;

    assert!(matches!(
        client(&server).events(&EventQuery::default()).await.unwrap_err(),
        Error::Decode(_)
    ));
}

#[tokio::test]
async fn coverage_404_degrades_to_unsupported_and_is_probed_once() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings/coverage"))
        .and(query_param("after", "1796379480"))
        .and(query_param("before", "1796379660"))
        .and(query_param("timelines", "1"))
        .respond_with(ResponseTemplate::new(404).set_body_raw(COVERAGE_404.as_bytes().to_vec(), "application/json"))
        .expect(1)
        .mount(&server)
        .await;

    let client = client(&server);

    assert_eq!(client.supports_coverage(), None);
    assert_eq!(
        client
            .coverage("curte", 1796379480.0, 1796379660.0, true)
            .await
            .unwrap(),
        None
    );
    assert_eq!(client.supports_coverage(), Some(false));

    // The capability is cached: the second call must not hit the server again.
    assert_eq!(
        client
            .coverage("curte", 1796379480.0, 1796379660.0, true)
            .await
            .unwrap(),
        None
    );
    server.verify().await;
}

#[tokio::test]
async fn coverage_parses_the_documented_shape_when_the_build_supports_it() {
    let server = MockServer::start().await;

    // Not a fixture: 0.18.4 refuses the route. This is the response shape from
    // docs/frigate-api.md §4.1, used to prove the model itself.
    let body = r#"{
        "spans": [{ "start_time": 10.0, "end_time": 20.0, "streams": ["main"] }],
        "codecs_compatible": true,
        "streams": {
            "main": { "video_codec": "h264", "has_audio": true, "audio_codec": "aac", "audio_rate": 48000, "bitrate": 4194304 }
        },
        "timelines": {
            "auto": [
                { "start_time": 10.0, "end_time": 20.0, "duration": 10100 },
                { "start_time": 20.0, "end_time": 30.0, "duration": 0 }
            ]
        }
    }"#;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings/coverage"))
        .respond_with(json_response(body))
        .mount(&server)
        .await;

    let client = client(&server);
    let coverage = client
        .coverage("curte", 10.0, 30.0, true)
        .await
        .unwrap()
        .expect("supported");

    assert_eq!(client.supports_coverage(), Some(true));
    assert_eq!(coverage.spans.len(), 1);
    assert_eq!(coverage.codecs_compatible, Some(true));
    assert_eq!(coverage.auto().len(), 2);
    assert!(coverage.auto()[1].is_skipped());
    assert_eq!(coverage.auto()[0].lead_in_ms(), 100.0);
}

#[tokio::test]
async fn event_context_composes_neighbours_on_the_same_camera() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/events/evt-1"))
        .respond_with(json_response(
            r#"{ "id": "evt-1", "camera": "curte", "label": "person", "start_time": 100.0, "end_time": 110.0 }"#,
        ))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .and(query_param("cameras", "curte"))
        .and(query_param("before", "100"))
        .and(query_param("limit", "1"))
        .and(query_param("sort", "date_desc"))
        .respond_with(json_response(
            r#"[{ "id": "evt-0", "camera": "curte", "label": "person", "start_time": 90.0, "end_time": 95.0 }]"#,
        ))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/api/events"))
        .and(query_param("cameras", "curte"))
        .and(query_param("after", "100"))
        .and(query_param("limit", "1"))
        .and(query_param("sort", "date_asc"))
        .respond_with(json_response(
            r#"[{ "id": "evt-2", "camera": "curte", "label": "person", "start_time": 120.0, "end_time": 130.0 }]"#,
        ))
        .mount(&server)
        .await;

    let context = client(&server).event_context("evt-1").await.unwrap();

    assert_eq!(context.event.id, "evt-1");
    assert_eq!(context.previous.as_ref().map(|event| event.id.as_str()), Some("evt-0"));
    assert_eq!(context.next.as_ref().map(|event| event.id.as_str()), Some("evt-2"));

    let range = context.merged_range.expect("all events finished");

    assert_eq!(range.start, 90.0);
    assert_eq!(range.end, Some(130.0));
}

#[tokio::test]
async fn bearer_token_and_cookie_are_injected_and_absent_by_default() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/version"))
        .respond_with(EchoAuth)
        .mount(&server)
        .await;

    let anonymous = FrigateClient::new(ClientConfig::new(server.uri())).unwrap();

    assert!(!anonymous.auth_enabled());
    assert_eq!(anonymous.version().await.unwrap().as_str(), "|");

    let authenticated = FrigateClient::new(
        ClientConfig::new(server.uri())
            .with_token("s3cret")
            .unwrap()
            .with_cookie("frigate_token=jwt")
            .unwrap(),
    )
    .unwrap();

    assert!(authenticated.auth_enabled());
    assert_eq!(
        authenticated.version().await.unwrap().as_str(),
        "Bearer s3cret|frigate_token=jwt"
    );
}

#[tokio::test]
async fn path_segments_cannot_escape_the_api_namespace() {
    let client = FrigateClient::new(ClientConfig::new("http://127.0.0.1:1")).unwrap();

    assert!(matches!(client.event("../config").await, Err(Error::Invalid(_))));
    assert!(matches!(
        client.coverage("../x", 1.0, 2.0, true).await,
        Err(Error::Invalid(_))
    ));
    assert!(matches!(
        client.vod_mapping("curte", 2.0, 1.0).await,
        Err(Error::Invalid(_))
    ));
    assert!(matches!(
        client.vod_playlist("/api/config").await,
        Err(Error::Invalid(_))
    ));
    assert!(matches!(
        client.vod_playlist("/vod/../api/config").await,
        Err(Error::Invalid(_))
    ));
}

const RECORDINGS: &str = include_str!("fixtures/frigate/recordings-1796379480-1796379660.json");
const RANGE_MASTER: &str = include_str!("fixtures/frigate/vod-range-1796379480-1796379660-master.m3u8");

#[tokio::test]
async fn recordings_and_playlists_are_plain_typed_get_requests() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .and(query_param("after", "1796379480"))
        .and(query_param("before", "1796379660"))
        .respond_with(json_response(RECORDINGS))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/start/1796379480/end/1796379660/master.m3u8"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(RANGE_MASTER.as_bytes().to_vec(), "application/vnd.apple.mpegurl"),
        )
        .mount(&server)
        .await;

    let client = client(&server);
    let segments = client
        .recordings("curte", 1_796_379_480.0, 1_796_379_660.0)
        .await
        .unwrap();

    assert_eq!(segments.len(), 19);
    assert_eq!(segments[0].start_time, 1_796_379_471.0);
    assert!((segments[0].duration - 10.122333).abs() < 1e-6);

    let master = client
        .vod_playlist("/vod/curte/start/1796379480/end/1796379660/master.m3u8")
        .await
        .unwrap();

    assert!(master.starts_with("#EXTM3U"));
    assert!(master.contains("index-v1.m3u8"));
}

#[tokio::test]
async fn a_missing_pinned_route_is_remembered_so_it_is_probed_once() {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/main/start/1/end/2/master.m3u8"))
        .respond_with(ResponseTemplate::new(404))
        .expect(1)
        .mount(&server)
        .await;

    let client = client(&server);
    let path = "/vod/curte/main/start/1/end/2/master.m3u8";

    assert_eq!(client.supports_pinned_vod(), None);
    assert_eq!(client.vod_playlist_pinned(path).await.unwrap(), None);
    assert_eq!(client.supports_pinned_vod(), Some(false));
    assert_eq!(client.vod_playlist_pinned(path).await.unwrap(), None);

    server.verify().await;
}

#[derive(Clone)]
struct FailThenSucceed {
    calls: Arc<AtomicUsize>,
    failures: usize,
    body: &'static str,
}

impl FailThenSucceed {
    fn new(failures: usize, body: &'static str) -> Self {
        Self {
            calls: Arc::new(AtomicUsize::new(0)),
            failures,
            body,
        }
    }
}

impl Respond for FailThenSucceed {
    fn respond(&self, _request: &Request) -> ResponseTemplate {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);

        if call < self.failures {
            ResponseTemplate::new(503)
        } else {
            json_response(self.body)
        }
    }
}

struct EchoAuth;

impl Respond for EchoAuth {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let header = |name: &str| {
            request
                .headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_owned()
        };

        ResponseTemplate::new(200).set_body_string(format!("{}|{}", header("authorization"), header("cookie")))
    }
}
