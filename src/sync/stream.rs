//! The in-process fan-out `GET /api/stream` reads.
//!
//! The sync worker is the only writer, so it is also the only publisher: it announces the rows it
//! just committed and the health of the cycle that wrote them. `/api/stream` subscribes to this
//! channel and turns each message into one server-sent event, so the browser learns about a new
//! event without asking for the list again.
//!
//! This is `tokio::sync::broadcast`: one sender in the process, one receiver per open browser tab.
//! Redis pub/sub only becomes necessary when more than one instance serves the same database
//! (IMPLEMENTATION_PLAN §8.2) — a local channel cannot reach a browser that reconnected to another
//! instance. Until then Redis stays off the critical path, as it already is for sync leadership.
//!
//! A subscriber that falls behind loses its oldest messages instead of stalling the writer. Every
//! message is an upsert by event id, so a gap costs one late row, never a corrupt list.

use std::sync::OnceLock;

use serde_json::{Value, json};
use tokio::sync::broadcast;

use crate::frigate::Event as FrigateEvent;
use crate::sync::state::ServerSync;

/// A new or changed event; `data` is one row of `GET /api/events`.
pub const EVENT_UPSERT: &str = "event.upsert";

/// An event that got its `end_time`; `data` is the same row, now finished.
pub const EVENT_END: &str = "event.end";

/// The sync worker's state after a cycle, the same numbers `/api/health` reports.
pub const SYNC_STATUS: &str = "sync.status";

/// Messages buffered per subscriber before the oldest are dropped.
const CAPACITY: usize = 256;

/// One message for every open stream.
#[derive(Debug, Clone, PartialEq)]
pub struct Message {
    /// The SSE event name the browser listens for.
    pub event: &'static str,
    /// The event's `data`, already serialized as the JSON the browser expects.
    pub data: Value,
}

fn channel() -> &'static broadcast::Sender<Message> {
    static CHANNEL: OnceLock<broadcast::Sender<Message>> = OnceLock::new();

    CHANNEL.get_or_init(|| broadcast::channel(CAPACITY).0)
}

/// A receiver for one open stream. Nothing published before the call is replayed: a page that
/// opens after a sync starts from its own first render, not from a queue of old rows.
pub fn subscribe() -> broadcast::Receiver<Message> {
    channel().subscribe()
}

/// How many streams are open right now: the gauge `GET /metrics` reports.
pub fn subscriber_count() -> usize {
    channel().receiver_count()
}

/// Announce one message. With no stream open the message is dropped, which is the normal state of
/// an app nobody is watching.
pub fn publish(event: &'static str, data: Value) {
    let _ = channel().send(Message { event, data });
}

/// Announce the events one committed `upsert` wrote, in the shape `GET /api/events` returns them.
///
/// The payload is built here rather than serializing [`FrigateEvent`] directly: Frigate's row also
/// carries `retain_indefinitely`, `thumbnail` and untyped extras that the API drops, and its `data`
/// blob is `null` when absent where the read model stores `{}`. A client merging these rows into a
/// page must see exactly what a refetch would have given it.
pub fn publish_events(events: &[FrigateEvent]) {
    if channel().receiver_count() == 0 {
        return;
    }

    for event in events {
        publish(event_name(event), payload(event));
    }
}

/// Announce the worker's health, in the shape of the `sync` object on `/api/health`.
pub fn publish_sync_status(servers: &[ServerSync]) {
    if channel().receiver_count() == 0 {
        return;
    }

    let ok = if servers.is_empty() {
        None
    } else {
        Some(servers.iter().all(|server| server.ok))
    };

    let last_sync = servers.iter().filter_map(|server| server.last_success_at).max();

    publish(
        SYNC_STATUS,
        json!({
            "ok": ok,
            "lastSyncAt": last_sync,
            "servers": servers,
        }),
    );
}

/// `event.end` once Frigate has closed the event, `event.upsert` while it is still running.
fn event_name(event: &FrigateEvent) -> &'static str {
    if event.end_time.is_some() {
        EVENT_END
    } else {
        EVENT_UPSERT
    }
}

fn payload(event: &FrigateEvent) -> Value {
    json!({
        "id": event.id,
        "camera": event.camera,
        "label": event.label,
        "sub_label": event.sub_label,
        "zones": event.zones,
        "start_time": event.start_time,
        "end_time": event.end_time,
        "top_score": event.top_score,
        "false_positive": event.false_positive.unwrap_or(false),
        "has_clip": event.has_clip,
        "has_snapshot": event.has_snapshot,
        "plus_id": event.plus_id,
        "box": event.bounding_box,
        "data": event.data.as_ref().map(|data| json!(data)).unwrap_or_else(|| json!({})),
    })
}
