//! The query-string vocabulary and the row shape shared by `GET /api/events` and the
//! `Events/Index` page.
//!
//! Both read the same feed through [`crate::models::event`], so both must understand the query
//! string the same way. Parsing lives here once instead of being mirrored in the page handler:
//! otherwise a filter could mean one thing in the URL bar and another in the JSON the grid pages
//! through.
//!
//! The parser is hand-written on purpose. The framework's query structs silently drop a parameter
//! that fails its rules (so `limit=500` would quietly become the default), answer `400` instead of
//! our `422` envelope, and keep only the last value of a repeated key. This endpoint's contract
//! needs strict `422`s and repeated array parameters.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::Value;

use crate::models::event::{self, DEFAULT_LIMIT, Filters, MAX_LIMIT, Sort};

/// How many characters of free text the search accepts.
const MAX_SEARCH_CHARS: usize = 200;

/// The row shape both the grid and the JSON feed read. Times stay epoch seconds as JSON numbers,
/// unlike the model, whose timestamps serialize as RFC 3339.
#[derive(Serialize)]
pub struct EventItem {
    pub id: String,
    pub camera: String,
    pub label: String,
    pub sub_label: Option<String>,
    pub zones: Vec<String>,
    pub start_time: f64,
    pub end_time: Option<f64>,
    pub top_score: Option<f64>,
    pub false_positive: bool,
    pub has_clip: bool,
    pub has_snapshot: bool,
    pub plus_id: Option<String>,
    #[serde(rename = "box")]
    pub bounding_box: Option<Value>,
    pub data: Value,
}

impl From<event::Event> for EventItem {
    fn from(event: event::Event) -> Self {
        Self {
            id: event.id,
            camera: event.camera,
            label: event.label,
            sub_label: event.sub_label,
            zones: serde_json::from_value(event.zones).unwrap_or_default(),
            start_time: event.start_time,
            end_time: event.end_time,
            top_score: event.top_score,
            false_positive: event.false_positive,
            has_clip: event.has_clip,
            has_snapshot: event.has_snapshot,
            plus_id: event.plus_id,
            bounding_box: event.bounding_box,
            data: event.data,
        }
    }
}

pub fn parse_filters(query: &str) -> Result<Filters, BTreeMap<String, Vec<String>>> {
    let pairs = pairs(query);
    let mut errors = Errors::default();
    let mut filters = Filters::default();

    for (key, _) in &pairs {
        if let Some(message) = unsupported(name_of(key)) {
            errors.add(name_of(key), message);
        }
    }

    filters.cameras = list(&pairs, "cameras");
    filters.labels = list(&pairs, "labels");
    filters.sub_labels = list(&pairs, "sub_labels");
    filters.zones = list(&pairs, "zones");
    filters.recognized_license_plates = list(&pairs, "recognized_license_plate");
    filters.after = number(&pairs, "after", &mut errors);
    filters.before = number(&pairs, "before", &mut errors);
    filters.min_score = score(&pairs, "min_score", &mut errors);
    filters.max_score = score(&pairs, "max_score", &mut errors);
    filters.min_length = seconds(&pairs, "min_length", &mut errors);
    filters.max_length = seconds(&pairs, "max_length", &mut errors);
    filters.has_clip = flag(&pairs, "has_clip", &mut errors);
    filters.in_progress = flag(&pairs, "in_progress", &mut errors);
    filters.q = search(&pairs, &mut errors);
    filters.sort = sort(&pairs, &mut errors);
    filters.limit = limit(&pairs, &mut errors);
    filters.offset = offset(&pairs, &mut errors);

    if let (Some(after), Some(before)) = (filters.after, filters.before)
        && after > before
    {
        errors.add("after", "The `after` parameter must not be later than `before`.");
    }

    if let (Some(min), Some(max)) = (filters.min_score, filters.max_score)
        && min > max
    {
        errors.add(
            "min_score",
            "The `min_score` parameter must not be greater than `max_score`.",
        );
    }

    if let (Some(min), Some(max)) = (filters.min_length, filters.max_length)
        && min > max
    {
        errors.add(
            "min_length",
            "The `min_length` parameter must not be greater than `max_length`.",
        );
    }

    errors.finish(filters)
}

/// Filters accumulate their messages by field, in the order the parameters were read.
#[derive(Default)]
struct Errors(BTreeMap<String, Vec<String>>);

impl Errors {
    fn add(&mut self, field: &str, message: impl Into<String>) {
        self.0.entry(field.to_owned()).or_default().push(message.into());
    }

    fn finish(self, filters: Filters) -> Result<Filters, BTreeMap<String, Vec<String>>> {
        if self.0.is_empty() { Ok(filters) } else { Err(self.0) }
    }
}

/// `camera`, `label` and `zone` are Frigate's legacy singular parameters; the API only exposes the
/// plural lists.
fn unsupported(name: &str) -> Option<&'static str> {
    match name {
        "camera" => Some("`camera` isn't supported; use `cameras[]`."),
        "label" => Some("`label` isn't supported; use `labels[]`."),
        "zone" => Some("`zone` isn't supported; use `zones[]`."),
        "include_thumbnails" => Some("`include_thumbnails` isn't supported; thumbnails have their own endpoint."),
        _ => None,
    }
}

/// A list parameter may arrive as `name[]=a&name[]=b`, as `name=a&name=b`, as `name=a,b`, or as any
/// mix of them. Values are trimmed and deduplicated, keeping the order they were sent in.
fn list(pairs: &[(String, String)], name: &str) -> Vec<String> {
    let mut values: Vec<String> = Vec::new();

    for (key, value) in pairs {
        if name_of(key) != name {
            continue;
        }

        for item in value.split(',') {
            let item = item.trim();

            if !item.is_empty() && !values.iter().any(|seen| seen == item) {
                values.push(item.to_owned());
            }
        }
    }

    values
}

/// The last non-blank value of a parameter, so `?limit=10&limit=20` reads as `20`, the way a query
/// string is normally read.
fn last<'a>(pairs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    pairs
        .iter()
        .rev()
        .find(|(key, _)| name_of(key) == name)
        .map(|(_, value)| value.as_str())
        .filter(|value| !value.trim().is_empty())
}

fn number(pairs: &[(String, String)], name: &str, errors: &mut Errors) -> Option<f64> {
    let raw = last(pairs, name)?;

    match raw.trim().parse::<f64>() {
        Ok(value) if value.is_finite() => Some(value),
        _ => {
            errors.add(name, format!("The `{name}` parameter must be a number."));
            None
        }
    }
}

fn score(pairs: &[(String, String)], name: &str, errors: &mut Errors) -> Option<f64> {
    let value = number(pairs, name, errors)?;

    if (0.0..=1.0).contains(&value) {
        Some(value)
    } else {
        errors.add(name, format!("The `{name}` parameter must be between 0 and 1."));
        None
    }
}

fn seconds(pairs: &[(String, String)], name: &str, errors: &mut Errors) -> Option<f64> {
    let value = number(pairs, name, errors)?;

    if value < 0.0 {
        errors.add(name, format!("The `{name}` parameter must be zero or more seconds."));
        None
    } else {
        Some(value)
    }
}

fn flag(pairs: &[(String, String)], name: &str, errors: &mut Errors) -> Option<bool> {
    match last(pairs, name)?.trim() {
        "1" | "true" => Some(true),
        "0" | "false" => Some(false),
        _ => {
            errors.add(name, format!("The `{name}` parameter must be 1, 0, true, or false."));
            None
        }
    }
}

fn sort(pairs: &[(String, String)], errors: &mut Errors) -> Sort {
    let Some(raw) = last(pairs, "sort") else {
        return Sort::default();
    };

    match Sort::parse(raw.trim()) {
        Some(sort) => sort,
        None => {
            errors.add(
                "sort",
                "The `sort` parameter must be one of date_asc, date_desc, score_asc, score_desc.",
            );
            Sort::default()
        }
    }
}

fn search(pairs: &[(String, String)], errors: &mut Errors) -> Option<String> {
    let raw = last(pairs, "q")?.trim();

    if raw.chars().count() > MAX_SEARCH_CHARS {
        errors.add(
            "q",
            format!("The `q` parameter must be at most {MAX_SEARCH_CHARS} characters."),
        );
        return None;
    }

    Some(raw.to_owned())
}

fn limit(pairs: &[(String, String)], errors: &mut Errors) -> u64 {
    let Some(raw) = last(pairs, "limit") else {
        return DEFAULT_LIMIT;
    };

    match raw.trim().parse::<u64>() {
        Ok(value) if (1..=MAX_LIMIT).contains(&value) => value,
        _ => {
            errors.add(
                "limit",
                format!("The `limit` parameter must be an integer between 1 and {MAX_LIMIT}."),
            );
            DEFAULT_LIMIT
        }
    }
}

fn offset(pairs: &[(String, String)], errors: &mut Errors) -> u64 {
    let Some(raw) = last(pairs, "offset") else {
        return 0;
    };

    match raw.trim().parse::<u64>() {
        Ok(value) => value,
        _ => {
            errors.add("offset", "The `offset` parameter must be a whole number of 0 or more.");
            0
        }
    }
}

/// `cameras[]` and `cameras` are the same parameter; only the brackets differ.
fn name_of(key: &str) -> &str {
    key.strip_suffix("[]").unwrap_or(key)
}

/// The query string as decoded `(name, value)` pairs, in the order the client sent them.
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

/// Percent-decode one query component. A malformed escape stays literal instead of failing the
/// request, matching what browsers and reverse proxies send us.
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
