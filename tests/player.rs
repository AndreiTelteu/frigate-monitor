//! Player contract tests: the derivation from real NVR captures, the seek math on that timeline,
//! the version-tolerant fetching (coverage 404, pinned VOD 404), the cache and the two URLs the
//! playback body hands to the browser.
//!
//! The fixtures under `tests/fixtures/frigate/` are verbatim captures from
//! `0.18.4-e078001` at `http://cogealac.nvr:5000`; see that directory's README for the URLs.

use std::time::Duration;

use app::frigate::{ClientConfig, FrigateClient, RecordingSegment};
use app::player::playlist::{self, Stream};
use app::player::seek::{manifest_time, wall_time};
use app::player::timeline::{self, Source};
use app::player::{self, EventRef};
use laravel::testing::prelude::*;
use laravel::time::ToSpan;
use wiremock::matchers::{method, path, path_regex, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const RECORDINGS: &str = include_str!("fixtures/frigate/recordings-1796379480-1796379660.json");
const RANGE_MASTER: &str = include_str!("fixtures/frigate/vod-range-1796379480-1796379660-master.m3u8");
const RANGE_MEDIA: &str = include_str!("fixtures/frigate/vod-range-1796379480-1796379660-index-v1.m3u8");
const EVENT_MASTER: &str = include_str!("fixtures/frigate/vod-event-1796379544.703305-lsyqwz-master.m3u8");
const EVENT_MEDIA: &str = include_str!("fixtures/frigate/vod-event-1796379544.703305-lsyqwz-index-v1.m3u8");

const EVENT_ID: &str = "1796379544.703305-lsyqwz";
const FROM: f64 = 1_796_379_480.0;
const TO: f64 = 1_796_379_660.0;

fn segments() -> Vec<RecordingSegment> {
    serde_json::from_str(RECORDINGS).expect("the recordings fixture parses")
}

fn client(server: &MockServer) -> FrigateClient {
    FrigateClient::new(
        ClientConfig::new(server.uri())
            .with_timeouts(Duration::from_secs(2), Duration::from_secs(3))
            .with_retries(0, Duration::from_millis(1)),
    )
    .unwrap()
}

fn playlist_response(body: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(body.as_bytes().to_vec(), "application/vnd.apple.mpegurl")
}

fn json_response(body: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(body.as_bytes().to_vec(), "application/json")
}

/// Mounts the whole 0.18.4 derivation path for `FROM..TO`: no coverage, no pinned VOD, the real
/// range playlist.
async fn mount_range(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/api/curte/recordings/coverage"))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .and(query_param("after", "1796379480"))
        .and(query_param("before", "1796379660"))
        .respond_with(json_response(RECORDINGS))
        .mount(server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/main/start/1796379480/end/1796379660/master.m3u8"))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/start/1796379480/end/1796379660/master.m3u8"))
        .respond_with(playlist_response(RANGE_MASTER))
        .mount(server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/start/1796379480/end/1796379660/index-v1.m3u8"))
        .respond_with(playlist_response(RANGE_MEDIA))
        .mount(server)
        .await;
}

/// The derived clip list must reproduce the manifest: the first playlist segment swallows the
/// partial first file plus the second file, every later segment is exactly one file.
#[test]
fn the_derived_clips_match_the_real_playlist_durations() {
    let durations = playlist::parse_durations(RANGE_MEDIA);
    let clips = timeline::clips(&segments(), &durations);

    assert_eq!(clips.len(), 19);
    assert_eq!(durations.len(), 18);

    assert_eq!(clips[0].duration + clips[1].duration, durations[0]);
    for (index, duration) in durations.iter().enumerate().skip(1) {
        assert_eq!(
            clips[index + 1].duration,
            *duration,
            "clip {} vs #EXTINF {index}",
            index + 1
        );
    }

    let total_clips: f64 = clips.iter().map(|clip| clip.duration).sum();
    let total_manifest: f64 = durations.iter().sum();
    assert_eq!(total_clips, total_manifest);
    assert_eq!(total_manifest, 181_139.0);

    // The first clip starts at the keyframe before the requested start (the mapping's clipFrom).
    assert!((clips[0].start_time - 1_796_379_479.457333).abs() < 0.002);
    assert!((clips[0].end_time - 1_796_379_481.122333).abs() < 0.002);
    assert_eq!(clips[0].duration, 1_665.0);
    assert_eq!(clips[1].duration, 10_322.0);
    assert_eq!(clips[18].duration, 10_000.0);
}

#[test]
fn the_inverse_maps_back_on_the_real_timeline() {
    let durations = playlist::parse_durations(RANGE_MEDIA);
    let clips = timeline::clips(&segments(), &durations);

    let samples = [
        1_796_379_480.0, // inside the partial first clip
        1_796_379_481.5, // inside the second file, after an overlapping boundary
        1_796_379_491.322333,
        1_796_379_500.0,
        1_796_379_559.0, // the 9.989 s × N stretch
        1_796_379_650.0,
        1_796_379_659.9,
    ];

    for t in samples {
        let offset = manifest_time(t, &clips);
        let back = wall_time(offset, &clips);
        assert!((back - t).abs() < 1e-6, "t={t} -> {offset} ms -> {back}");
    }

    // A clip boundary with the usual file overlap still maps back exactly.
    let boundary = clips[1].end_time;
    assert_eq!(boundary, 1_796_379_491.322);
    assert!((wall_time(manifest_time(boundary, &clips), &clips) - boundary).abs() < 1e-6);

    // Seeking to the event inside this range uses the same list.
    assert!((manifest_time(1_796_379_544.703305, &clips) - 66_067.305).abs() < 1.0);
}

#[test]
fn the_event_playlist_matches_its_extinf() {
    let durations = playlist::parse_durations(EVENT_MEDIA);
    let clips = timeline::event_clips(1_796_379_544.703305, 1_796_379_558.964237, &durations);

    assert_eq!(durations, vec![15_623.0]);
    assert_eq!(clips.len(), 1);
    assert_eq!(clips[0].duration, durations[0]);
    assert!((clips[0].start_time - 1_796_379_543.341237).abs() < 1e-6);
    assert!((clips[0].end_time - 1_796_379_558.964237).abs() < 1e-6);
    assert!((manifest_time(1_796_379_544.703305, &clips) - 1_362.068).abs() < 0.01);
    assert!((wall_time(0.0, &clips) - 1_796_379_543.341237).abs() < 1e-6);
}

/// `wallTime(manifestTime(t))` across a gap: the timeline snaps to the next clip instead of
/// pretending the missing seconds exist. The live NVR has no recording gaps in its retained
/// history (6 days, 8 641 segments/day, zero discontinuities > 15 s), so this uses a synthetic gap.
#[test]
fn a_gap_snaps_forward_and_still_inverts_inside_clips() {
    let clips: Vec<_> = [(100.0, 110.0, 10_000.0), (140.0, 150.0, 10_000.0)]
        .into_iter()
        .map(|(start, end, duration)| app::frigate::TimelineClip {
            start_time: start,
            end_time: end,
            duration,
            extra: Default::default(),
        })
        .collect();

    assert_eq!(manifest_time(125.0, &clips), 10_000.0);
    assert_eq!(wall_time(manifest_time(125.0, &clips), &clips), 140.0);
    assert!((wall_time(manifest_time(145.0, &clips), &clips) - 145.0).abs() < 1e-6);
}

#[laravel::test]
async fn the_timeline_derives_from_segments_when_coverage_is_missing(_app: Application) {
    let server = MockServer::start().await;
    mount_range(&server).await;

    let timeline = player::fetch_timeline(&client(&server), "curte", FROM, TO)
        .await
        .unwrap();

    assert_eq!(timeline.source, Source::Segments);
    assert_eq!(timeline.stream, "auto");
    assert_eq!(timeline.windows.len(), 1);
    assert_eq!(
        timeline.windows[0].hls_url,
        "/frigate/vod/curte/start/1796379480/end/1796379660/index-v1.m3u8"
    );
    assert_eq!(timeline.windows[0].source, Source::Segments);
    assert!(timeline.codecs_compatible);
    assert!(timeline.unavailable.is_empty());
    assert_eq!(timeline.spans.len(), 1);
    assert_eq!(timeline.spans[0].start_time, 1_796_379_479.457333);
    assert_eq!(timeline.spans[0].streams, vec!["main".to_owned()]);

    let clips = &timeline.timelines["auto"];
    assert_eq!(clips.len(), 19);
    assert_eq!(clips.iter().map(|clip| clip.duration).sum::<f64>(), 181_139.0);
}

#[laravel::test]
async fn a_build_with_pinned_vod_gets_the_pinned_url(_app: Application) {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings/coverage"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .respond_with(json_response(RECORDINGS))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/main/start/1796379480/end/1796379660/master.m3u8"))
        .respond_with(playlist_response(RANGE_MASTER))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/main/start/1796379480/end/1796379660/index-v1.m3u8"))
        .respond_with(playlist_response(RANGE_MEDIA))
        .mount(&server)
        .await;

    let client = client(&server);
    let timeline = player::fetch_timeline(&client, "curte", FROM, TO).await.unwrap();

    assert_eq!(timeline.stream, "main");
    assert_eq!(
        timeline.windows[0].hls_url,
        "/frigate/vod/curte/main/start/1796379480/end/1796379660/index-v1.m3u8"
    );
    assert_eq!(client.supports_pinned_vod(), Some(true));
}

#[laravel::test]
async fn the_timeline_is_cached_for_ten_seconds(_app: Application) {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings/coverage"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .respond_with(json_response(RECORDINGS))
        .expect(1)
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/main/start/1796379480/end/1796379660/master.m3u8"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/start/1796379480/end/1796379660/master.m3u8"))
        .respond_with(playlist_response(RANGE_MASTER))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/curte/start/1796379480/end/1796379660/index-v1.m3u8"))
        .respond_with(playlist_response(RANGE_MEDIA))
        .mount(&server)
        .await;

    let client = client(&server);

    let first = player::fetch_timeline(&client, "curte", FROM, TO).await.unwrap();
    let second = player::fetch_timeline(&client, "curte", FROM, TO).await.unwrap();

    assert_eq!(first, second);
    server.verify().await;
}

#[laravel::test]
async fn a_broken_cache_value_is_a_miss_not_an_error(app: Application) {
    let server = MockServer::start().await;
    mount_range(&server).await;

    laravel::cache::put(
        &player::cache_key("curte", FROM, TO),
        "an older timeline shape",
        10.seconds(),
    )
    .await
    .unwrap();

    let timeline = player::fetch_timeline(&client(&server), "curte", FROM, TO)
        .await
        .unwrap();

    assert_eq!(timeline.timelines["auto"].len(), 19);
    let _ = app;
}

#[laravel::test]
async fn playback_prefers_the_pinned_range_and_falls_back_to_the_event_playlist(_app: Application) {
    let server = MockServer::start().await;

    // Pinned and unpinned ranges have no recordings for this event.
    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(b"[]".to_vec(), "application/json"))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/event/1796379544.703305-lsyqwz/master.m3u8"))
        .respond_with(playlist_response(EVENT_MASTER))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path("/vod/event/1796379544.703305-lsyqwz/index-v1.m3u8"))
        .respond_with(playlist_response(EVENT_MEDIA))
        .mount(&server)
        .await;

    let playback = player::playback(
        &client(&server),
        EventRef {
            id: EVENT_ID,
            camera: "curte",
            start: 1_796_379_544.703305,
            end: 1_796_379_558.964237,
        },
    )
    .await
    .unwrap();

    assert_eq!(playback.source, Source::Playlist);
    assert_eq!(playback.stream, "auto");
    assert_eq!(
        playback.hls_url,
        "/frigate/vod/event/1796379544.703305-lsyqwz/index-v1.m3u8?padding=5"
    );
    assert_eq!(
        playback.clip_url,
        "/frigate/api/events/1796379544.703305-lsyqwz/clip.mp4?padding=3"
    );
    assert_eq!(
        playback.poster_url,
        "/frigate/api/events/1796379544.703305-lsyqwz/thumbnail.webp"
    );
    assert_eq!(
        playback.snapshot_url,
        "/frigate/api/events/1796379544.703305-lsyqwz/snapshot.jpg"
    );
    assert_eq!(playback.range.start, 1_796_379_544.703305);
    assert_eq!(playback.range.end, 1_796_379_558.964237);
    assert!(playback.codecs_compatible);

    let clips = &playback.timelines["auto"];
    assert_eq!(clips.len(), 1);
    assert_eq!(clips[0].duration, 15_623.0);
    assert!(!playback.hls_url.contains("/api/vod/"));
}

#[laravel::test]
async fn playback_uses_the_range_manifest_when_recordings_exist(_app: Application) {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .respond_with(json_response(RECORDINGS))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path(
            "/vod/curte/main/start/1796379544.703305/end/1796379558.964237/master.m3u8",
        ))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path(
            "/vod/curte/start/1796379544.703305/end/1796379558.964237/master.m3u8",
        ))
        .respond_with(playlist_response(RANGE_MASTER))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path(
            "/vod/curte/start/1796379544.703305/end/1796379558.964237/index-v1.m3u8",
        ))
        .respond_with(playlist_response(RANGE_MEDIA))
        .mount(&server)
        .await;

    let playback = player::playback(
        &client(&server),
        EventRef {
            id: EVENT_ID,
            camera: "curte",
            start: 1_796_379_544.703305,
            end: 1_796_379_558.964237,
        },
    )
    .await
    .unwrap();

    assert_eq!(playback.source, Source::Segments);
    assert_eq!(
        playback.hls_url,
        "/frigate/vod/curte/start/1796379544.703305/end/1796379558.964237/index-v1.m3u8"
    );
    assert!(!playback.timelines["auto"].is_empty());
}

#[laravel::test]
async fn playback_of_a_merged_range_uses_that_range_for_the_manifest(_app: Application) {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .respond_with(json_response(RECORDINGS))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path_regex(r"^/vod/curte/main/start/.+/master\.m3u8$"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    // The derivation asks for the manifest of the clip boundaries it found inside the range, not
    // for the raw numbers, so these mocks accept any range under this camera.
    Mock::given(method("GET"))
        .and(path_regex(r"^/vod/curte/start/.+/master\.m3u8$"))
        .respond_with(playlist_response(RANGE_MASTER))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path_regex(r"^/vod/curte/start/.+/index-v1\.m3u8$"))
        .respond_with(playlist_response(RANGE_MEDIA))
        .mount(&server)
        .await;

    let playback = player::playback_range(
        &client(&server),
        EventRef {
            id: EVENT_ID,
            camera: "curte",
            start: 1_796_379_544.703305,
            end: 1_796_379_558.964237,
        },
        1_796_379_400.0,
        1_796_379_700.0,
    )
    .await
    .unwrap();

    // `range` is the merged range that was asked for, never the event; the URL stays on the proxy
    // route and the derivation narrows it to the clips that exist inside the range.
    assert_eq!(playback.range.start, 1_796_379_400.0);
    assert_eq!(playback.range.end, 1_796_379_700.0);
    assert!(playback.hls_url.starts_with("/frigate/vod/curte/start/"));
    // The browser gets the media playlist itself: the master names a single variant, so reading it
    // again in the player would only add a round trip.
    assert!(playback.hls_url.ends_with("/index-v1.m3u8"));
    assert!(!playback.hls_url.contains("/api/vod/"));
    assert!(playback.clip_url.contains(EVENT_ID));
    assert!(playback.poster_url.contains(EVENT_ID));
    assert!(!playback.timelines["auto"].is_empty());
}

#[laravel::test]
async fn the_playback_of_a_range_is_cached(_app: Application) {
    let server = MockServer::start().await;

    Mock::given(method("GET"))
        .and(path("/api/curte/recordings"))
        .respond_with(json_response(RECORDINGS))
        .expect(1)
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path_regex(r"^/vod/curte/main/start/.+/master\.m3u8$"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path_regex(r"^/vod/curte/start/.+/master\.m3u8$"))
        .respond_with(playlist_response(RANGE_MASTER))
        .expect(1)
        .mount(&server)
        .await;

    Mock::given(method("GET"))
        .and(path_regex(r"^/vod/curte/start/.+/index-v1\.m3u8$"))
        .respond_with(playlist_response(RANGE_MEDIA))
        .expect(1)
        .mount(&server)
        .await;

    let client = client(&server);
    let event = EventRef {
        id: EVENT_ID,
        camera: "curte",
        start: 1_796_379_544.703305,
        end: 1_796_379_558.964237,
    };

    let first = player::playback_range(&client, event, 1_796_379_400.0, 1_796_379_700.0)
        .await
        .unwrap();
    let second = player::playback_range(&client, event, 1_796_379_400.0, 1_796_379_700.0)
        .await
        .unwrap();

    assert_eq!(first, second);
    server.verify().await;
}

#[test]
fn the_range_url_builder_never_targets_the_json_mapping_route() {
    let url = playlist::range_hls_url("curte", FROM, TO, Stream::Main).unwrap();
    assert_eq!(
        url,
        "/frigate/vod/curte/main/start/1796379480/end/1796379660/master.m3u8"
    );
    assert!(!url.contains("/api/vod/"));
}
