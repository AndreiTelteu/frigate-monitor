//! `GET /api/stream`: the server-sent event stream the app's pages subscribe to.
//!
//! One connection per browser tab, opened once by the client store (`resources/js/lib/events-store.ts`)
//! and shared by every component that shows events. The stream carries what the sync worker just
//! committed, so a new or finished event appears without refetching the list:
//!
//! ```text
//! event: event.upsert   data: {"id":"…","camera":"curte","label":"person","start_time":…,…}
//! event: event.end      data: {"id":"…","end_time":…,…}
//! event: sync.status    data: {"ok":true,"lastSyncAt":…,"servers":[…]}
//! ```
//!
//! The payload is the same row `GET /api/events` returns, so a client merges a message into its
//! list exactly as it would merge a page. The framework sends an SSE comment every 15 s on a quiet
//! stream and sets `X-Accel-Buffering: no`, which keeps nginx from holding events back.
//!
//! The connection ends when the server shuts down; the browser reconnects to the new instance.
//! There is deliberately no end event — a `</stream>` event would make the browser stop
//! reconnecting, and a feed that only ends at deploy must resume on its own.

use tokio::sync::broadcast;

use laravel::http::Json;
use laravel::http::sse::{Event, EventStream};

use crate::sync::stream;

pub async fn index() -> EventStream {
    let mut receiver = stream::subscribe();

    EventStream::channel(async move |sender| {
        loop {
            match receiver.recv().await {
                Ok(message) => sender.send(Event::new(message.event, Json(message.data))).await?,
                // A tab that fell behind keeps its connection and receives the next message. Every
                // event is an upsert by id, so a gap delays a row instead of corrupting the list.
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::warn!(skipped, "an event stream subscriber fell behind");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }

        Ok(())
    })
    .without_end_event()
    .with_header("cache-control", "no-cache")
    .with_header("content-type", "text/event-stream")
}
