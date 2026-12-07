//! Typed failures for every Frigate call.
//!
//! The taxonomy is deliberately transport-oriented so callers (sync worker, health page,
//! auth layer) can branch on it: a `401` must trigger a token refresh, a `404` is often a
//! deleted event, and `Timeout`/`Network` mean "Frigate is slow or down" and are retryable
//! at a higher level.

/// A Frigate request failed.
///
/// `Clone` is intentional: the shared client caches construction errors and the UI only
/// needs an owned, printable value. Underlying `reqwest`/`serde_json` errors are flattened
/// into strings so the enum stays `Clone + Eq`.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("frigate rejected the request as unauthorized (HTTP 401)")]
    Unauthorized,

    #[error("frigate rejected the request as forbidden (HTTP 403)")]
    Forbidden,

    #[error("frigate resource was not found (HTTP 404)")]
    NotFound,

    #[error("frigate returned HTTP {0}")]
    Upstream(u16),

    #[error("frigate request timed out")]
    Timeout,

    #[error("could not decode the frigate response: {0}")]
    Decode(String),

    #[error("could not reach frigate: {0}")]
    Network(String),

    #[error("invalid frigate request: {0}")]
    Invalid(String),
}

impl Error {
    /// True for failures where another attempt can plausibly succeed.
    ///
    /// The client already retries 5xx and timeouts twice; this is for callers that run
    /// their own longer-lived backoff (sync worker, health probe).
    pub fn is_transient(&self) -> bool {
        matches!(self, Self::Upstream(status) if *status >= 500) || matches!(self, Self::Timeout | Self::Network(_))
    }

    /// A stable, low-cardinality name for logs and metric labels.
    ///
    /// This is deliberately not the message: messages may quote a URL, and a metric label is
    /// kept for the lifetime of the process.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Unauthorized => "unauthorized",
            Self::Forbidden => "forbidden",
            Self::NotFound => "not_found",
            Self::Upstream(_) => "upstream",
            Self::Timeout => "timeout",
            Self::Network(_) => "network",
            Self::Decode(_) => "decode",
            Self::Invalid(_) => "invalid",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_errors_are_transient_but_contract_errors_are_not() {
        assert!(Error::Timeout.is_transient());
        assert!(Error::Network("connection refused".to_owned()).is_transient());
        assert!(Error::Upstream(503).is_transient());
        assert!(!Error::Upstream(409).is_transient());
        assert!(!Error::Unauthorized.is_transient());
        assert!(!Error::NotFound.is_transient());
        assert!(!Error::Invalid("bad id".to_owned()).is_transient());
    }
}
