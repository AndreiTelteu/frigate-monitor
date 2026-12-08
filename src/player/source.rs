//! The asynchronous half of the player: fetch what Frigate has, cache it for ten seconds and
//! expose the two response bodies.
//!
//! Version tolerance lives here. `RECORDINGS/coverage` is the preferred source when a build has
//! it; on 0.18.4 it answers 404 and the timeline is derived from recording segments plus the
//! duration list of the exact HLS manifest (see [`crate::player::timeline`]). The response shape
//! is identical in both cases and carries `source`, so the player never guesses.
//!
//! The cache is the application's default store (`CACHE_STORE`, `redis` in deployment). A cache
//! error is a miss, never a failure: the timeline is recomputed and served.

use std::collections::BTreeMap;
use std::time::Duration;

use laravel::cache;
use laravel::time::ToSpan;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::frigate::{Coverage, Error, FrigateClient, TimelineClip};
use crate::player::playlist::{self, Stream};
use crate::player::timeline::{self, Range, Source, Timeline, Window};
use crate::telemetry::metrics;

/// Derived timelines change on the recording cadence, not per request; ten seconds is enough to
/// collapse a page's burst of calls without making the sync lag visible.
pub const CACHE_TTL_SECONDS: u64 = 10;

/// A cache round trip is expected in single-digit milliseconds. Bounding it keeps a down Redis a
/// sub-second miss instead of the store's default five-second connection timeout.
const CACHE_OPERATION_TIMEOUT: Duration = Duration::from_millis(500);

/// One event's playback contract.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playback {
    pub hls_url: String,
    pub clip_url: String,
    pub poster_url: String,
    pub snapshot_url: String,
    pub range: Range,
    pub timelines: BTreeMap<String, Vec<TimelineClip>>,
    pub codecs_compatible: bool,
    pub stream: String,
    pub source: Source,
}

/// The fields playback needs from the local event row.
#[derive(Clone, Copy, Debug)]
pub struct EventRef<'a> {
    pub id: &'a str,
    pub camera: &'a str,
    pub start: f64,
    pub end: f64,
}

/// `GET /api/timeline`: one or more manifests covering `from..to`, with the local markers added by
/// the handler.
pub async fn timeline(client: &FrigateClient, camera: &str, from: f64, to: f64) -> Result<Timeline, Error> {
    let key = cache_key(camera, from, to);

    cached("player_timeline", &key, || derive(client, camera, from, to)).await
}

/// `GET /api/events/:id/playback`.
///
/// A pinned `main` range is preferred: it is a single codec and needs no discontinuity handling.
/// This build answers 404 for the pinned route, so the derivation falls back to the unpinned range
/// and, when no recordings overlap the event at all, to the event's own playlist.
pub async fn playback(client: &FrigateClient, event: EventRef<'_>) -> Result<Playback, Error> {
    playback_range(client, event, event.start, event.end).await
}

/// The same contract for an arbitrary manifest range that contains the event.
///
/// The review page asks for the merged range around an event, which is normally wider than the
/// event itself; `range` in the body is the manifest's range, not the event's. The event-specific
/// URLs (clip, poster, snapshot) and the playlist fallback stay anchored at the event.
pub async fn playback_range(
    client: &FrigateClient,
    event: EventRef<'_>,
    from: f64,
    to: f64,
) -> Result<Playback, Error> {
    let (camera, start, end) = (event.camera, event.start, event.end);

    if !(start.is_finite() && end.is_finite()) || start >= end {
        return Err(Error::Invalid(format!(
            "the event range must be finite with start < end, got {start}..{end}"
        )));
    }

    if !(from.is_finite() && to.is_finite()) || from >= to {
        return Err(Error::Invalid(format!(
            "the manifest range must be finite with start < end, got {from}..{to}"
        )));
    }

    // The review page and its prefetch ask for the same merged range within a second of each other;
    // the cache makes the second one skip the recordings call and both playlist fetches.
    let key = windows_cache_key(camera, from, to);
    let derived = match cached("player_windows", &key, || derive_windows(client, camera, from, to)).await {
        Ok(windows) => windows,
        Err(Error::NotFound) => Vec::new(),
        Err(error) => return Err(error),
    };

    let (hls_url, timelines, stream, source) = match derived
        .into_iter()
        .find(|window| window.timelines.values().any(|clips| !clips.is_empty()))
    {
        Some(window) => (window.hls_url, window.timelines, window.stream, window.source),
        None => {
            let path = playlist::event_path(event.id)?;
            let (durations, media_path) = fetch_durations(client, &path).await?;
            let clips = timeline::event_clips(start, end, &durations);

            if clips.is_empty() {
                return Err(Error::Decode("the event playlist has no media segments".to_owned()));
            }

            let mut timelines = BTreeMap::new();
            timelines.insert("auto".to_owned(), clips);

            (
                playlist::proxy(&media_path),
                timelines,
                "auto".to_owned(),
                Source::Playlist,
            )
        }
    };

    Ok(Playback {
        hls_url,
        clip_url: playlist::event_clip_url(event.id)?,
        poster_url: playlist::event_poster_url(event.id)?,
        snapshot_url: playlist::event_snapshot_url(event.id)?,
        range: Range { start: from, end: to },
        timelines,
        codecs_compatible: true,
        stream,
        source,
    })
}

/// A stable cache key on the camera and the millisecond range.
pub fn cache_key(camera: &str, from: f64, to: f64) -> String {
    range_key("timeline", camera, from, to)
}

/// The manifest windows of one range, cached apart from the timeline: they are a different type.
fn windows_cache_key(camera: &str, from: f64, to: f64) -> String {
    range_key("windows", camera, from, to)
}

fn range_key(kind: &str, camera: &str, from: f64, to: f64) -> String {
    format!(
        "player:{kind}:{camera}:{}:{}",
        (from * 1000.0).round() as i64,
        (to * 1000.0).round() as i64
    )
}

/// `cache` is the metric label, so the timeline and the manifest windows keep separate hit rates.
async fn cached<T, F, Fut>(cache: &str, key: &str, compute: F) -> Result<T, Error>
where
    T: Serialize + DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<T, Error>>,
{
    let mut cache_available = true;

    match tokio::time::timeout(CACHE_OPERATION_TIMEOUT, cache::get::<T>(key)).await {
        Ok(Ok(Some(value))) => {
            metrics::cache_lookup(cache, "hit");

            return Ok(value);
        }
        Ok(Ok(None)) => metrics::cache_lookup(cache, "miss"),
        Ok(Err(error)) => {
            cache_available = false;
            metrics::cache_lookup(cache, "error");
            tracing::debug!(%error, key, "the timeline cache is unavailable; computing");
        }
        Err(_) => {
            cache_available = false;
            metrics::cache_lookup(cache, "error");
            tracing::debug!(key, "the timeline cache timed out; computing");
        }
    }

    let value = compute().await?;

    if cache_available {
        match tokio::time::timeout(
            CACHE_OPERATION_TIMEOUT,
            cache::put(key, &value, (CACHE_TTL_SECONDS as i64).seconds()),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                tracing::debug!(%error, key, "the timeline could not be cached; serving it uncached");
            }
            Err(_) => {
                tracing::debug!(key, "the timeline cache write timed out; serving it uncached");
            }
        }
    }

    Ok(value)
}

async fn derive(client: &FrigateClient, camera: &str, from: f64, to: f64) -> Result<Timeline, Error> {
    let mut windows = Vec::new();
    let mut codecs_compatible = true;

    for (start, end) in timeline::windows(from, to) {
        match client.coverage(camera, start, end, true).await {
            Ok(Some(coverage)) => {
                codecs_compatible &= coverage.codecs_compatible.unwrap_or(true);
                windows.push(window_from_coverage(camera, start, end, coverage)?);
            }
            Ok(None) | Err(Error::NotFound) => {
                windows.extend(derive_windows(client, camera, start, end).await?);
            }
            Err(error) => return Err(error),
        }
    }

    let clips: Vec<TimelineClip> = windows
        .iter()
        .flat_map(|window| window.timelines.get("auto").cloned().unwrap_or_default())
        .collect();

    let first = windows.first();
    let mut timelines = BTreeMap::new();

    if let Some(window) = first {
        timelines = window.timelines.clone();
    }

    Ok(Timeline {
        camera: camera.to_owned(),
        range: Range { start: from, end: to },
        source: first.map_or(Source::Segments, |window| window.source),
        stream: first.map_or_else(|| Stream::Auto.as_str().to_owned(), |window| window.stream.clone()),
        codecs_compatible,
        spans: timeline::spans(&clips),
        timelines,
        windows,
        unavailable: timeline::unavailable(&clips, from, to),
    })
}

async fn derive_windows(client: &FrigateClient, camera: &str, from: f64, to: f64) -> Result<Vec<Window>, Error> {
    let segments = timeline::overlapping(client.recordings(camera, from, to).await?, from, to);

    if segments.is_empty() {
        let hls_url = playlist::range_hls_url(camera, from, to, Stream::Auto)?;

        return Ok(vec![Window {
            start: from,
            end: to,
            hls_url,
            source: Source::Segments,
            stream: Stream::Auto.as_str().to_owned(),
            timelines: empty_timelines(),
        }]);
    }

    let mut windows = Vec::new();

    for chunk in timeline::chunks(&segments, timeline::SAFE_CLIPS_PER_MANIFEST) {
        let start = chunk[0].start_time.max(from);
        let end = chunk[chunk.len() - 1].end_time.min(to);
        let (durations, stream, media_path) = fetch_range_playlist(client, camera, start, end).await?;
        let clips = timeline::clips(chunk, &durations);

        windows.push(Window {
            start,
            end,
            hls_url: playlist::proxy(&media_path),
            source: Source::Segments,
            stream: stream.as_str().to_owned(),
            timelines: one_timeline(clips),
        });
    }

    Ok(windows)
}

fn window_from_coverage(camera: &str, start: f64, end: f64, coverage: Coverage) -> Result<Window, Error> {
    let main_only = !coverage.spans.is_empty()
        && coverage
            .spans
            .iter()
            .all(|span| span.streams.iter().any(|stream| stream == "main"));
    let stream = if main_only && coverage.timeline("main").is_some() {
        Stream::Main
    } else {
        Stream::Auto
    };

    Ok(Window {
        start,
        end,
        hls_url: playlist::range_hls_url(camera, start, end, stream)?,
        source: Source::Coverage,
        stream: stream.as_str().to_owned(),
        timelines: coverage.timelines,
    })
}

/// Fetches the manifest's duration list, preferring the pinned `main` route. A 404 there means this
/// build does not serve pinned ranges (0.18.4), so the unpinned route is used from then on.
///
/// The path returned is the media playlist the durations came from, not the master that named it:
/// the master of these builds lists exactly one variant, so handing the browser the media playlist
/// saves it a request without taking away a choice.
async fn fetch_range_playlist(
    client: &FrigateClient,
    camera: &str,
    from: f64,
    to: f64,
) -> Result<(Vec<f64>, Stream, String), Error> {
    let pinned = playlist::range_path(camera, from, to, Stream::Main);

    if let Some(master) = client.vod_playlist_pinned(&pinned).await? {
        let (durations, media_path) = durations_from_master(client, &pinned, &master).await?;

        return Ok((durations, Stream::Main, media_path));
    }

    let path = playlist::range_path(camera, from, to, Stream::Auto);
    let (durations, media_path) = fetch_durations(client, &path).await?;

    Ok((durations, Stream::Auto, media_path))
}

/// The durations of the playlist at `path` and the path of the media playlist that holds them.
async fn fetch_durations(client: &FrigateClient, path: &str) -> Result<(Vec<f64>, String), Error> {
    let master = client.vod_playlist(path).await?;

    durations_from_master(client, path, &master).await
}

async fn durations_from_master(client: &FrigateClient, path: &str, master: &str) -> Result<(Vec<f64>, String), Error> {
    let Some(variant) = playlist::parse_variant(master) else {
        return Ok((playlist::parse_durations(master), path.to_owned()));
    };

    let media_path = playlist::resolve_variant(path, &variant);
    let media = client.vod_playlist(&media_path).await?;

    Ok((playlist::parse_durations(&media), media_path))
}

fn one_timeline(clips: Vec<TimelineClip>) -> BTreeMap<String, Vec<TimelineClip>> {
    let mut timelines = BTreeMap::new();

    if !clips.is_empty() {
        timelines.insert("auto".to_owned(), clips);
    }

    timelines
}

fn empty_timelines() -> BTreeMap<String, Vec<TimelineClip>> {
    let mut timelines = BTreeMap::new();
    timelines.insert("auto".to_owned(), Vec::new());
    timelines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_keys_are_stable_and_include_the_millisecond_range() {
        assert_eq!(
            cache_key("curte", 1796379480.0, 1796379660.0),
            "player:timeline:curte:1796379480000:1796379660000"
        );
        assert_eq!(
            cache_key("curte", 1796379480.1234, 1796379660.9876),
            "player:timeline:curte:1796379480123:1796379660988"
        );
        assert_ne!(
            cache_key("curte", 1796379480.0, 1796379660.0),
            cache_key("curte", 1796379480.0, 1796379661.0)
        );
    }

    #[test]
    fn the_cache_ttl_is_ten_seconds() {
        assert_eq!(CACHE_TTL_SECONDS, 10);
    }
}
