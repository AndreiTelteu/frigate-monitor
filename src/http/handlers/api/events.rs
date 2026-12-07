//! `GET /api/events`: the filtered, sorted, paginated JSON feed the events grid reads.
//!
//! The query string is parsed once here instead of through `Query<T>`: the framework's query
//! structs silently drop a parameter that fails its rules (so `limit=500` would quietly become the
//! default), answer `400` instead of our `422` envelope, and keep only the last value of a repeated
//! key. This endpoint's contract needs strict `422`s and repeated array parameters, so the parser
//! below normalizes the query string and hands the model a validated [`Filters`].

use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use laravel::prelude::*;
use serde::Serialize;
use serde_json::{Value, json};

use crate::models::event::{self, DEFAULT_LIMIT, Filters, MAX_LIMIT, Sort};

/// How many characters of free text the search accepts.
const MAX_SEARCH_CHARS: usize = 200;

pub async fn index(request: Request) -> laravel::Result<Response> {
    let filters = match parse_filters(request.uri().query().unwrap_or_default()) {
        Ok(filters) => filters,
        Err(details) => return Ok(invalid(details)),
    };

    let state = event::feed_state(&filters).await?;
    let etag = etag(&filters, &state);

    if etag_matches(request.header("if-none-match"), &etag) {
        return Ok(StatusCode::NOT_MODIFIED.into_response().with_header("etag", etag));
    }

    let feed = event::feed(&filters, state.server_id).await?;

    Ok(Json(FeedResponse {
        items: feed.items.into_iter().map(EventItem::from).collect(),
        next_offset: feed.next_offset,
        total: state.total,
    })
    .with_header("etag", etag)
    .with_header("cache-control", "private, no-cache"))
}

#[derive(Serialize)]
struct FeedResponse {
    items: Vec<EventItem>,
    #[serde(rename = "nextOffset")]
    next_offset: Option<u64>,
    total: i64,
}

/// The row shape the grid reads. Times stay epoch seconds as JSON numbers, unlike the model, whose
/// timestamps serialize as RFC 3339.
#[derive(Serialize)]
struct EventItem {
    id: String,
    camera: String,
    label: String,
    sub_label: Option<String>,
    zones: Vec<String>,
    start_time: f64,
    end_time: Option<f64>,
    top_score: Option<f64>,
    false_positive: bool,
    has_clip: bool,
    has_snapshot: bool,
    plus_id: Option<String>,
    #[serde(rename = "box")]
    bounding_box: Option<Value>,
    data: Value,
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

/// The ETag hashes the normalized filters with the filtered `count` and `max(updated_at)`, so a
/// revalidating client costs one aggregate instead of the page query. Hashing the serialized body
/// instead would need the page query before the `304` could be decided, and any in-progress event
/// would rewrite it on every sync.
fn etag(filters: &Filters, state: &event::FeedState) -> String {
    let mut hasher = DefaultHasher::new();

    canonical(filters).hash(&mut hasher);
    state.server_id.hash(&mut hasher);
    state.total.hash(&mut hasher);
    state
        .latest_update
        .map(|updated| updated.as_nanosecond())
        .hash(&mut hasher);

    format!("\"{:016x}\"", hasher.finish())
}

/// A stable text form of the filters: list values are sorted, so `?cameras=a,b` and `?cameras=b,a`
/// share one ETag.
fn canonical(filters: &Filters) -> String {
    let mut parts = Vec::new();

    push_list(&mut parts, "cameras", &filters.cameras);
    push_list(&mut parts, "labels", &filters.labels);
    push_list(&mut parts, "sub_labels", &filters.sub_labels);
    push_list(&mut parts, "zones", &filters.zones);
    push_list(
        &mut parts,
        "recognized_license_plate",
        &filters.recognized_license_plates,
    );
    push_number(&mut parts, "after", filters.after);
    push_number(&mut parts, "before", filters.before);
    push_number(&mut parts, "min_score", filters.min_score);
    push_number(&mut parts, "max_score", filters.max_score);
    push_number(&mut parts, "min_length", filters.min_length);
    push_number(&mut parts, "max_length", filters.max_length);
    push_flag(&mut parts, "has_clip", filters.has_clip);
    push_flag(&mut parts, "in_progress", filters.in_progress);

    if let Some(q) = &filters.q {
        parts.push(format!("q={q}"));
    }

    parts.push(format!("sort={}", filters.sort.as_str()));
    parts.push(format!("limit={}", filters.limit));
    parts.push(format!("offset={}", filters.offset));

    parts.join("&")
}

fn push_list(parts: &mut Vec<String>, name: &str, values: &[String]) {
    if values.is_empty() {
        return;
    }

    let mut values: Vec<&str> = values.iter().map(String::as_str).collect();
    values.sort_unstable();
    values.dedup();

    parts.push(format!("{name}={}", values.join(",")));
}

fn push_number(parts: &mut Vec<String>, name: &str, value: Option<f64>) {
    if let Some(value) = value {
        parts.push(format!("{name}={value}"));
    }
}

fn push_flag(parts: &mut Vec<String>, name: &str, value: Option<bool>) {
    if let Some(value) = value {
        parts.push(format!("{name}={}", u8::from(value)));
    }
}

/// `If-None-Match` holds one or more entity tags; `W/` and `*` both make a match.
fn etag_matches(header: Option<&str>, etag: &str) -> bool {
    let Some(header) = header else {
        return false;
    };

    header.split(',').any(|candidate| {
        let candidate = candidate.trim();

        candidate == "*" || candidate.trim_start_matches("W/") == etag.trim_start_matches("W/")
    })
}

fn parse_filters(query: &str) -> Result<Filters, BTreeMap<String, Vec<String>>> {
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
