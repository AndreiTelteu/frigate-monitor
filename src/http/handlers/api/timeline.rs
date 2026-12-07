//! `GET /api/timeline?camera=&from=&to=`: the spans, clip timelines, recording gaps and local
//! event markers for one camera window.
//!
//! The range is split into manifests of at most two hours (and, inside the player, below the 1080
//! clip limit) before any playlist is requested. `timelines` describes the first manifest; the
//! `windows` array carries one entry per manifest with its own `hlsUrl`, so a longer request is
//! still playable. Markers always come from the local read model.

use std::collections::BTreeMap;

use laravel::prelude::*;
use serde::Serialize;
use serde_json::json;

use crate::frigate;
use crate::models::event;
use crate::player::{self, Timeline};

/// Upper bound on one request; it is internally split into two-hour manifests.
const MAX_RANGE_SECONDS: f64 = 48.0 * 3600.0;

pub async fn index(request: Request) -> laravel::Result<Response> {
    let query = match parse(request.uri().query().unwrap_or_default()) {
        Ok(query) => query,
        Err(details) => return Ok(invalid(details)),
    };

    let client = match frigate::shared() {
        Ok(client) => client,
        Err(error) => {
            return Ok(upstream(
                "frigate_unavailable",
                error.to_string(),
                StatusCode::SERVICE_UNAVAILABLE,
            ));
        }
    };

    let timeline = match player::fetch_timeline(client, &query.camera, query.from, query.to).await {
        Ok(timeline) => timeline,
        Err(error) => return Ok(upstream_error(error)),
    };

    let markers = event::markers(&query.camera, query.from, query.to).await?;

    Ok(Json(TimelineResponse { timeline, markers }).with_header("cache-control", "private, max-age=10"))
}

#[derive(Serialize)]
struct TimelineResponse {
    #[serde(flatten)]
    timeline: Timeline,
    markers: Vec<event::Marker>,
}

#[derive(Debug)]
struct Query {
    camera: String,
    from: f64,
    to: f64,
}

fn invalid(details: BTreeMap<String, Vec<String>>) -> Response {
    Json(json!({
        "error": {
            "code": "invalid_query",
            "message": "The query parameters are invalid.",
            "details": details,
        }
    }))
    .with_status(StatusCode::UNPROCESSABLE_ENTITY)
}

fn upstream_error(error: frigate::Error) -> Response {
    let status = match error {
        frigate::Error::NotFound => StatusCode::NOT_FOUND,
        frigate::Error::Invalid(_) => StatusCode::BAD_REQUEST,
        _ => StatusCode::BAD_GATEWAY,
    };

    upstream("frigate_error", error.to_string(), status)
}

fn upstream(code: &str, message: String, status: StatusCode) -> Response {
    Json(json!({
        "error": {
            "code": code,
            "message": message,
        }
    }))
    .with_status(status)
}

fn parse(query: &str) -> Result<Query, BTreeMap<String, Vec<String>>> {
    let pairs = pairs(query);
    let mut errors = BTreeMap::<String, Vec<String>>::new();

    let camera = last(&pairs, "camera").map(str::to_owned).unwrap_or_default();

    if camera.is_empty() {
        errors
            .entry("camera".to_owned())
            .or_default()
            .push("The `camera` parameter is required.".to_owned());
    } else if !valid_segment(&camera) {
        errors
            .entry("camera".to_owned())
            .or_default()
            .push("The `camera` parameter may only contain letters, digits, '-', '_' and '.'.".to_owned());
    }

    let from = number(&pairs, "from", &mut errors);
    let to = number(&pairs, "to", &mut errors);

    if let (Some(from), Some(to)) = (from, to) {
        if from >= to {
            errors
                .entry("from".to_owned())
                .or_default()
                .push("The `from` parameter must be earlier than `to`.".to_owned());
        } else if to - from > MAX_RANGE_SECONDS {
            errors.entry("to".to_owned()).or_default().push(format!(
                "The range must be at most {} hours.",
                MAX_RANGE_SECONDS / 3600.0
            ));
        }
    }

    if !errors.is_empty() {
        return Err(errors);
    }

    Ok(Query {
        camera,
        from: from.expect("validated"),
        to: to.expect("validated"),
    })
}

fn number(pairs: &[(String, String)], name: &str, errors: &mut BTreeMap<String, Vec<String>>) -> Option<f64> {
    let Some(raw) = last(pairs, name) else {
        errors
            .entry(name.to_owned())
            .or_default()
            .push(format!("The `{name}` parameter is required."));
        return None;
    };

    match raw.parse::<f64>() {
        Ok(value) if value.is_finite() => Some(value),
        _ => {
            errors
                .entry(name.to_owned())
                .or_default()
                .push(format!("The `{name}` parameter must be a number."));
            None
        }
    }
}

fn valid_segment(value: &str) -> bool {
    value
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.'))
}

fn last<'a>(pairs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    pairs
        .iter()
        .rev()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
        .filter(|value| !value.trim().is_empty())
}

fn pairs(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .filter_map(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            let key = decode(key);

            (!key.is_empty()).then(|| (key, decode(value)))
        })
        .collect()
}

fn decode(component: &str) -> String {
    let bytes = component.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                decoded.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => match (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                (Some(high), Some(low)) => {
                    decoded.push(high * 16 + low);
                    index += 3;
                }
                _ => {
                    decoded.push(b'%');
                    index += 1;
                }
            },
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }

    String::from_utf8_lossy(&decoded).into_owned()
}

fn hex(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
