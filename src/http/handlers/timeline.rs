//! `GET /timeline`: one camera's day on the timeline page.
//!
//! The coverage and marker payloads are the same ones `GET /api/timeline` serves: the window is the
//! server's local day, and [`crate::player::fetch_timeline`] splits it into two-hour manifests and
//! derives spans, gaps and clips exactly as the player does. Nothing is derived a second time here.
//!
//! The calendar list (`recordingsSummary`) comes from Frigate's `GET /api/recordings/summary`, the
//! only route on 0.18.4 that names days without a camera. A day answer changes once per recording
//! cycle, not per request, so it is cached for five minutes — long enough to keep a calendar and a
//! day-change burst off the NVR, short enough that a new day appears promptly. A summary failure is
//! a miss, never a page failure: the page still renders today's (empty) timeline.

use std::collections::BTreeMap;
use std::time::Duration;

use laravel::cache;
use laravel::db::{self, col};
use laravel::http::client;
use laravel::inertia::{self, Page};
use laravel::prelude::*;
use laravel::time::{Dates, ToSpan, civil, tz::TimeZone};
use serde::Serialize;

use crate::frigate;
use crate::models::{Camera, event};
use crate::player::{self, Gap, Range, Source, Timeline};
use crate::telemetry::metrics;

/// Five minutes: a calendar does not need per-request freshness, and a day boundary is not a
/// second-long event.
const SUMMARY_TTL_SECONDS: i64 = 300;

/// Matches the timeline cache's bound: a down Redis becomes a miss instead of a stalled page.
const CACHE_OPERATION_TIMEOUT: Duration = Duration::from_millis(500);

const SUMMARY_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[laravel::query]
pub struct TimelineQuery {
    pub camera: Option<String>,
    pub day: Option<String>,
    /// Event to highlight when arriving from `Events/Show`'s "open in timeline" link.
    pub event: Option<String>,
}

pub async fn index(Query(query): Query<TimelineQuery>) -> laravel::Result<Page> {
    let zone = TimeZone::system();
    let today = laravel::now().with_time_zone(zone.clone()).date();
    let summary = recordings_summary(zone.iana_name().unwrap_or("UTC")).await;

    let day = query
        .day
        .as_deref()
        .and_then(parse_day)
        .unwrap_or_else(|| default_day(&summary, today));

    let cameras = cameras().await?;
    let camera = query
        .camera
        .as_deref()
        .filter(|name| valid_camera(name))
        .map(str::to_owned)
        .or_else(|| cameras.first().map(|option| option.name.clone()))
        .unwrap_or_default();

    let (from, to) = day_bounds(day, &zone)?;
    let (coverage, error) = coverage(&camera, from, to).await;
    let markers = if camera.is_empty() {
        Vec::new()
    } else {
        event::markers(&camera, from, to).await?
    };
    let selected_event = query.event.filter(|id| !id.trim().is_empty());

    Ok(inertia::render(
        "Timeline/Index",
        TimelinePage {
            camera,
            day: day.format("%Y-%m-%d").to_string(),
            coverage,
            markers,
            recordings_summary: summary,
            cameras,
            selected_event,
            error,
        },
    ))
}

/// The day the page opens on when the URL does not name one. Today is preferred; an empty today (a
/// fresh install, a paused recorder) falls back to the latest day that actually has recordings, so
/// the first visit is never a blank timeline.
pub fn default_day(summary: &[String], today: civil::Date) -> civil::Date {
    let today_text = today.format("%Y-%m-%d").to_string();

    if summary.is_empty() || summary.iter().any(|day| day == &today_text) {
        return today;
    }

    summary
        .iter()
        .filter(|day| day.as_str() <= today_text.as_str())
        .rev()
        .find_map(|day| day.parse().ok())
        .unwrap_or(today)
}

/// Local midnight to local midnight. Across a daylight-saving change this is 23 or 25 hours, which
/// is exactly what the day's coverage should be.
pub fn day_bounds(day: civil::Date, zone: &TimeZone) -> laravel::Result<(f64, f64)> {
    let start = day.at(0, 0, 0, 0).to_zoned_datetime(zone.clone())?;
    let end = day.tomorrow()?.at(0, 0, 0, 0).to_zoned_datetime(zone.clone())?;

    Ok((start.timestamp().as_second() as f64, end.timestamp().as_second() as f64))
}

fn parse_day(raw: &str) -> Option<civil::Date> {
    raw.trim().parse().ok()
}

fn valid_camera(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

/// The day's coverage, or an honest "nothing recorded" window plus the upstream error. A missing
/// NVR must not turn the whole page into an error page: the calendar and the day navigator still
/// work, and the client shows the empty state with the reason.
async fn coverage(camera: &str, from: f64, to: f64) -> (Timeline, Option<String>) {
    if camera.is_empty() {
        return (empty_timeline(camera, from, to), None);
    }

    let frigate = match frigate::shared() {
        Ok(frigate) => frigate,
        Err(error) => return (empty_timeline(camera, from, to), Some(error.to_string())),
    };

    match player::fetch_timeline(frigate, camera, from, to).await {
        Ok(coverage) => (coverage, None),
        Err(error) => (empty_timeline(camera, from, to), Some(error.to_string())),
    }
}

fn empty_timeline(camera: &str, from: f64, to: f64) -> Timeline {
    Timeline {
        camera: camera.to_owned(),
        range: Range { start: from, end: to },
        source: Source::Segments,
        stream: "auto".to_owned(),
        codecs_compatible: true,
        spans: Vec::new(),
        timelines: BTreeMap::new(),
        windows: Vec::new(),
        unavailable: vec![Gap {
            start_time: from,
            end_time: to,
        }],
    }
}

/// The days Frigate reports recordings for, as ISO dates. Cached, and empty on any upstream error.
async fn recordings_summary(zone: &str) -> Vec<String> {
    let key = format!("timeline:recordings-summary:{zone}");
    let mut cache_available = true;

    match tokio::time::timeout(CACHE_OPERATION_TIMEOUT, cache::get::<Vec<String>>(&key)).await {
        Ok(Ok(Some(days))) => {
            metrics::cache_lookup("recordings_summary", "hit");

            return days;
        }
        Ok(Ok(None)) => metrics::cache_lookup("recordings_summary", "miss"),
        Ok(Err(error)) => {
            cache_available = false;
            metrics::cache_lookup("recordings_summary", "error");
            tracing::debug!(%error, "the recordings summary cache is unavailable; fetching");
        }
        Err(_) => {
            cache_available = false;
            metrics::cache_lookup("recordings_summary", "error");
            tracing::debug!("the recordings summary cache timed out; fetching");
        }
    }

    let Ok(frigate) = frigate::shared() else {
        return Vec::new();
    };

    let days = match fetch_summary(frigate.base_url(), zone).await {
        Ok(days) => days,
        Err(error) => {
            tracing::debug!(%error, "the recordings summary could not be fetched");
            return Vec::new();
        }
    };

    if cache_available && !days.is_empty() {
        match tokio::time::timeout(
            CACHE_OPERATION_TIMEOUT,
            cache::put(&key, &days, SUMMARY_TTL_SECONDS.seconds()),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(error)) => tracing::debug!(%error, "the recordings summary could not be cached"),
            Err(_) => tracing::debug!("the recordings summary cache write timed out"),
        }
    }

    days
}

async fn fetch_summary(base_url: &str, zone: &str) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>> {
    let url = format!("{base_url}/api/recordings/summary");
    let mut request = client::get(&url)
        .query([("timezone", zone)])
        .timeout(SUMMARY_REQUEST_TIMEOUT)
        .accept_json()
        .ensure_successful();

    if let Some(token) = env_non_empty("FRIGATE_TOKEN") {
        request = request.token(token);
    }

    if let Some(cookie) = env_non_empty("FRIGATE_COOKIE") {
        request = request.header("cookie", cookie);
    }

    let body: BTreeMap<String, bool> = request.await?.json()?;

    Ok(body
        .into_iter()
        .filter(|(_, recorded)| *recorded)
        .map(|(day, _)| day)
        .collect())
}

fn env_non_empty(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

/// The cameras the selector offers: the catalogue's enabled cameras plus any camera the sync has
/// seen an event for (a camera removed from Frigate still has history worth reviewing).
async fn cameras() -> laravel::Result<Vec<CameraOption>> {
    let mut options: Vec<CameraOption> = Camera::query()
        .filter(Camera::enabled.eq(true))
        .get()
        .await?
        .into_iter()
        .map(|camera| CameraOption {
            name: camera.name,
            friendly_name: camera.friendly_name,
        })
        .collect();

    options.sort_by(|left, right| left.name.cmp(&right.name));

    for name in seen_cameras().await? {
        if !options.iter().any(|option| option.name == name) {
            options.push(CameraOption {
                name,
                friendly_name: None,
            });
        }
    }

    Ok(options)
}

#[derive(db::FromRow)]
struct CameraRow {
    camera: String,
}

async fn seen_cameras() -> laravel::Result<Vec<String>> {
    let rows: Vec<CameraRow> = db::table("events")
        .select(("camera",))
        .group_by(["camera"])
        .order_by(col("camera").asc())
        .get()
        .await?;

    Ok(rows.into_iter().map(|row| row.camera).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TimelinePage {
    camera: String,
    day: String,
    coverage: Timeline,
    markers: Vec<event::Marker>,
    recordings_summary: Vec<String>,
    cameras: Vec<CameraOption>,
    selected_event: Option<String>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CameraOption {
    name: String,
    friendly_name: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_day_clamps_to_the_latest_recorded_day() {
        let today = civil::date(2026, 12, 7);

        assert_eq!(default_day(&[], today), today);
        assert_eq!(default_day(&["2026-12-07".to_owned()], today), today);
        assert_eq!(
            default_day(&["2026-12-05".to_owned(), "2026-12-06".to_owned()], today)
                .format("%Y-%m-%d")
                .to_string(),
            "2026-12-06"
        );
        // A day after today (skewed data) must not open the page further ahead than today.
        assert_eq!(
            default_day(&["2026-12-08".to_owned()], today)
                .format("%Y-%m-%d")
                .to_string(),
            "2026-12-07"
        );
    }

    #[test]
    fn a_day_window_is_local_midnight_to_midnight() {
        let (from, to) = day_bounds(civil::date(2026, 12, 7), &TimeZone::UTC).unwrap();

        assert_eq!(from, 1_796_601_600.0);
        assert_eq!(to - from, 86_400.0);
    }
}
