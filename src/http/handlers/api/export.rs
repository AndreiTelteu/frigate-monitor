//! `GET /api/events/{event}/export`: one event's metadata as a JSON download.
//!
//! The export is built from the local read model alone, so it works while the NVR is unreachable.
//! It intentionally carries no Frigate URL, no app-internal media path and no credential: the
//! document is meant to leave the application (a mail attachment, a ticket, a script), so it must
//! stay useful without also disclosing how this deployment reaches Frigate.
//!
//! The file name is derived from the camera and the event start, then sanitized: a camera name or
//! an id from upstream is untrusted input for a `Content-Disposition` header, where a `/`, `\` or
//! `..` would invite path traversal in whatever saves the file.

use laravel::http::Download;
use laravel::prelude::*;
use serde::Serialize;
use serde_json::Value;

use crate::http::handlers::event_feed::EventItem;
use crate::http::handlers::events::{NoteItem, TagItem, notes, tags};
use crate::models::event::Event;

/// Bumped when the document shape changes in a way a consumer must notice.
const SCHEMA_VERSION: u32 = 1;

/// Long enough for any camera name, short enough that the whole file name stays well inside the
/// common 255-byte limit even with the timestamp and extension.
const MAX_STEM_CHARS: usize = 80;

pub async fn show(Params(id): Params<String>) -> laravel::Result<Download> {
    let Some(event) = Event::query().filter(Event::id.eq(&id)).first().await? else {
        return Err(laravel::abort(404));
    };

    let notes = notes(&id, None).await?;
    let tags = tags(&id).await?;
    let item = EventItem::from(event);

    let document = ExportDocument {
        schema_version: SCHEMA_VERSION,
        exported_at: laravel::now().timestamp().as_second(),
        event: ExportedEvent::from(item),
        notes,
        tags,
        links: ExportLinks {
            event: format!("/events/{id}"),
        },
    };

    let body = serde_json::to_vec_pretty(&document)?;
    let name = format!(
        "{}_{}.json",
        safe_stem(&document.event.camera),
        document.event.start_time.floor() as i64
    );

    Ok(Download::new(name, body)
        .content_type("application/json")
        .with_header("cache-control", "private, no-store"))
}

/// Keep only characters that are safe in a quoted file name: ASCII alphanumerics, `-` and `_`.
/// Everything else (including `.`, `/`, `\`, quotes and control characters) becomes `_`, so the
/// result can never be `..` or contain a path separator. An empty camera falls back to `event`.
fn safe_stem(raw: &str) -> String {
    let stem: String = raw
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '_'
            }
        })
        .take(MAX_STEM_CHARS)
        .collect();

    if stem.trim_matches('_').is_empty() {
        "event".to_owned()
    } else {
        stem
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportDocument {
    schema_version: u32,
    /// Epoch seconds, matching the event times in the document.
    exported_at: i64,
    event: ExportedEvent,
    notes: Vec<NoteItem>,
    tags: Vec<TagItem>,
    links: ExportLinks,
}

/// The event row without the local `server_id`: a reader of the export has no use for it, and it
/// would be the only thing tying the document to this installation.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportedEvent {
    id: String,
    camera: String,
    label: String,
    sub_label: Option<String>,
    zones: Vec<String>,
    start_time: f64,
    end_time: Option<f64>,
    /// Wall-clock length of the event, or `null` while it is still running.
    duration_seconds: Option<f64>,
    top_score: Option<f64>,
    false_positive: bool,
    has_clip: bool,
    has_snapshot: bool,
    plus_id: Option<String>,
    #[serde(rename = "box")]
    bounding_box: Option<Value>,
    /// Frigate's own per-detection attributes, kept verbatim (plate, attributes, scores).
    data: Value,
}

impl From<EventItem> for ExportedEvent {
    fn from(item: EventItem) -> Self {
        Self {
            duration_seconds: item.end_time.map(|end| (end - item.start_time).max(0.0)),
            id: item.id,
            camera: item.camera,
            label: item.label,
            sub_label: item.sub_label,
            zones: item.zones,
            start_time: item.start_time,
            end_time: item.end_time,
            top_score: item.top_score,
            false_positive: item.false_positive,
            has_clip: item.has_clip,
            has_snapshot: item.has_snapshot,
            plus_id: item.plus_id,
            bounding_box: item.bounding_box,
            data: item.data,
        }
    }
}

/// A relative path into this application, never an absolute URL: the recipient's host is not
/// necessarily the exporter's, and an absolute URL would disclose it.
#[derive(Serialize)]
struct ExportLinks {
    event: String,
}

#[cfg(test)]
mod tests {
    use super::safe_stem;

    #[test]
    fn a_camera_name_cannot_smuggle_a_path_separator_into_the_file_name() {
        assert_eq!(safe_stem("../evil/..\\camera"), "___evil____camera");
        assert!(!safe_stem("../evil").contains('/'));
        assert!(!safe_stem("..\\evil").contains('\\'));
    }

    #[test]
    fn an_empty_or_symbol_only_camera_falls_back_to_a_plain_stem() {
        assert_eq!(safe_stem(""), "event");
        assert_eq!(safe_stem(".."), "event");
        assert_eq!(safe_stem("/\\"), "event");
    }
}
