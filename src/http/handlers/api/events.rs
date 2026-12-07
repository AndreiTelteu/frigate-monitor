//! `GET /api/events`: the filtered, sorted, paginated JSON feed the events grid reads.
//!
//! The query string is parsed by [`crate::http::handlers::event_feed`], the same parser the
//! `Events/Index` page uses, so the URL state and this endpoint can never disagree.

use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use laravel::prelude::*;
use serde::Serialize;
use serde_json::json;

use crate::http::handlers::event_feed::{EventItem, parse_filters};
use crate::models::event::{self, Filters};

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
