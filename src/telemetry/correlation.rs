//! The correlation ID of the work currently running.
//!
//! Every HTTP request already has an ID: the framework puts it in the `request` span every log
//! line inherits, and returns it as `X-Request-Id`. This module makes the same ID reachable from
//! code that does not have the `Request` value — the Frigate client — so the upstream call can
//! carry it as `X-Request-Id` too. Catching a slow `/api/health` response and searching the NVR's
//! logs for the same ID is the whole point.
//!
//! A sync tick has no request, so [`generate`] mints an ID for the cycle.

use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// The header that carries the correlation ID on outgoing Frigate calls.
pub const HEADER: &str = "x-request-id";

tokio::task_local! {
    static CURRENT: Arc<str>;
}

/// Run `future` with `id` as the current correlation ID.
pub async fn scoped<F: Future>(id: impl Into<Arc<str>>, future: F) -> F::Output {
    CURRENT.scope(id.into(), future).await
}

/// The current ID, or `None` outside a scoped request or cycle.
pub fn current() -> Option<Arc<str>> {
    CURRENT.try_with(Arc::clone).ok()
}

/// A fresh ID for work that did not arrive over HTTP, such as a sync tick.
///
/// The value is a nanosecond timestamp plus a process-wide sequence number: unique enough for
/// log correlation within one deployment, and made only of characters a request ID may carry.
pub fn generate() -> Arc<str> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos())
        .unwrap_or(0);
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);

    format!("{nanos:x}-{sequence:x}").into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_generated_id_is_safe_to_send_as_a_header() {
        let first = generate();
        let second = generate();

        assert_ne!(first, second);
        assert!(
            first
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b':')),
            "{first} is not a request id"
        );
        assert!(current().is_none(), "generating an id does not install it");
    }

    #[tokio::test]
    async fn a_scoped_id_is_visible_to_the_work_inside_it_only() {
        assert!(current().is_none());

        let seen = scoped("req-123", async move { current() }).await;

        assert_eq!(seen.as_deref(), Some("req-123"));
        assert!(current().is_none(), "the id does not leak past the scope");
    }

    #[tokio::test]
    async fn nested_scopes_restore_the_outer_id() {
        scoped("outer", async {
            scoped("inner", async {
                assert_eq!(current().as_deref(), Some("inner"));
            })
            .await;

            assert_eq!(current().as_deref(), Some("outer"));
        })
        .await;
    }
}
