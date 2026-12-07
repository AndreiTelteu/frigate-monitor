//! SPIKE (PBI 001): minimal, direct Frigate client used only to prove the stack.
//!
//! This module is deliberately free of framework types. The typed client, retries,
//! pagination and error taxonomy arrive in PBI 005; this code will be deleted then.

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// Number of events the spike page renders.
pub const SPIKE_EVENT_LIMIT: usize = 10;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FrigateEvent {
    pub id: String,
    pub camera: String,
    pub label: String,
    #[serde(default)]
    pub sub_label: Option<String>,
    pub start_time: f64,
    #[serde(default)]
    pub end_time: Option<f64>,
    #[serde(default)]
    pub top_score: Option<f64>,
    #[serde(default)]
    pub has_clip: bool,
    #[serde(default)]
    pub has_snapshot: bool,
}

#[derive(Debug)]
pub struct SpikeEvents {
    pub events: Vec<FrigateEvent>,
    pub error: Option<String>,
    pub frigate_base_url: String,
    pub vod_base_url: String,
}

pub async fn fetch_recent_events() -> SpikeEvents {
    let Some(base_url) = env_value("FRIGATE_URL") else {
        return SpikeEvents {
            events: Vec::new(),
            error: Some("Frigate unreachable: FRIGATE_URL is not configured".to_owned()),
            frigate_base_url: String::new(),
            vod_base_url: String::new(),
        };
    };

    let vod_base_url =
        env_value("FRIGATE_VOD_BASE").unwrap_or_else(|| format!("{}/vod", base_url.trim_end_matches('/')));
    let events = fetch_events(&base_url, env_value("FRIGATE_TOKEN").as_deref()).await;

    match events {
        Ok(events) => SpikeEvents {
            events,
            error: None,
            frigate_base_url: base_url,
            vod_base_url,
        },
        Err(error) => SpikeEvents {
            events: Vec::new(),
            error: Some(error),
            frigate_base_url: base_url,
            vod_base_url,
        },
    }
}

async fn fetch_events(base_url: &str, token: Option<&str>) -> Result<Vec<FrigateEvent>, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("Frigate unreachable: could not build HTTP client ({error})"))?;

    let mut request = client.get(events_url(base_url, SPIKE_EVENT_LIMIT));

    if let Some(token) = token {
        request = request.bearer_auth(token);
    }

    let response = request
        .send()
        .await
        .map_err(|error| format!("Frigate unreachable: {error}"))?;

    if !response.status().is_success() {
        return Err(format!("Frigate returned HTTP {} for /api/events", response.status()));
    }

    let mut events: Vec<FrigateEvent> = response
        .json()
        .await
        .map_err(|error| format!("Frigate returned an unreadable events payload: {error}"))?;

    events.truncate(SPIKE_EVENT_LIMIT);

    Ok(events)
}

fn events_url(base_url: &str, limit: usize) -> String {
    format!("{}/api/events?limit={limit}", base_url.trim_end_matches('/'))
}

/// HLS playlists live at `/vod/`, never under `/api/vod/`.
pub fn vod_url(vod_base_url: &str, event_id: &str) -> String {
    format!("{}/event/{event_id}/master.m3u8", vod_base_url.trim_end_matches('/'))
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_url_joins_base_without_double_slashes() {
        assert_eq!(
            events_url("http://frigate.local:5000/", 10),
            "http://frigate.local:5000/api/events?limit=10"
        );
    }

    #[test]
    fn vod_url_uses_root_vod_path() {
        assert_eq!(
            vod_url("http://frigate.local:5000/vod", "1796379544.703305-lsyqwz"),
            "http://frigate.local:5000/vod/event/1796379544.703305-lsyqwz/master.m3u8"
        );
    }
}
