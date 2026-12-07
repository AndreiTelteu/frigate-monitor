//! What may never reach a log line, a metric label or an error page.
//!
//! The app holds three kinds of secret at runtime: the local session cookie and CSRF token, the
//! Frigate JWT in `frigate_token`, and the Frigate username/password used to obtain it. None of
//! them is ever logged deliberately; this module keeps the deliberate paths honest.
//!
//! - [`safe_path`] strips a query string before a path becomes a log field or a metric label. A
//!   proxy may forward `?token=…`, and a label is kept forever, so the value must never cross.
//! - [`Secret`] is the only text a credential-bearing value is allowed to render as, for the
//!   `Debug` impls that still have to exist (the client config, the login outcome).

use std::fmt;

/// A path's longest prefix kept in a label; longer paths are truncated.
pub const MAX_PATH_CHARS: usize = 64;

/// A path safe to log or label: no query string, no fragment, bounded in length.
///
/// The query is dropped rather than redacted because every caller only needs the route; keeping
/// parameter names would invite a future value to slip back in.
pub fn safe_path(path: &str) -> String {
    let path = path.split(['?', '#']).next().unwrap_or_default();

    if path.is_empty() {
        return "/".to_owned();
    }

    let mut safe: String = path.chars().take(MAX_PATH_CHARS).collect();

    if path.chars().count() > MAX_PATH_CHARS {
        safe.push('…');
    }

    safe
}

/// A credential-bearing value. `Debug` and `Display` never reproduce it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Secret;

impl fmt::Display for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("<redacted>")
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("<redacted>")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_query_string_never_becomes_a_label() {
        assert_eq!(safe_path("/api/events?token=eyJhbGciOi.payload"), "/api/events");
        assert_eq!(safe_path("/frigate/api/config?password=hunter2"), "/frigate/api/config");
        assert_eq!(safe_path("/metrics#fragment"), "/metrics");
        assert_eq!(safe_path(""), "/");
    }

    #[test]
    fn long_paths_are_bounded() {
        let path = "/".to_owned() + &"a".repeat(MAX_PATH_CHARS * 2);
        let safe = safe_path(&path);

        assert_eq!(safe.chars().count(), MAX_PATH_CHARS + 1);
        assert!(safe.ends_with('…'));
    }

    #[test]
    fn a_secret_never_renders_its_value() {
        let rendered = format!("{Secret} {Secret:?}");

        assert_eq!(rendered, "<redacted> <redacted>");
        assert!(!rendered.contains("eyJhbGciOi"));
    }
}
