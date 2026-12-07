//! The login rate limit: five attempts a minute per IP, kept in Redis.
//!
//! Redis is never on the critical path for this project, so a failed Redis operation falls back
//! to the in-process `memory` store instead of blocking the login. The fallback is logged once and
//! still throttles; it is only per-process and resets on restart, which is an accepted trade-off
//! for the single-instance v1 deployment. Tests use the `memory` store directly so their counters
//! stay isolated and no test needs a live Redis.

use std::sync::OnceLock;

use laravel::cache;
use laravel::config::app::Environment;
use laravel::time::ToSpan;

const ATTEMPTS: i64 = 5;

/// Count this request and say whether it is within the limit.
pub async fn allow(ip: &str) -> bool {
    let key = format!("login:{ip}");

    match increment_in(primary_store(), &key).await {
        Ok(count) => count <= ATTEMPTS,
        Err(error) => {
            warn_degraded(&error);

            // If even the in-process store fails, allow the attempt: a broken limiter must not
            // lock everyone out of the application.
            match increment_in("memory", &key).await {
                Ok(count) => count <= ATTEMPTS,
                Err(_) => true,
            }
        }
    }
}

/// Forget an IP's attempts after a successful login.
pub async fn forget(ip: &str) {
    let key = format!("login:{ip}");

    if let Ok(store) = cache::store(primary_store())
        && store.forget(&key).await.is_ok()
    {
        return;
    }

    if let Ok(store) = cache::store("memory") {
        let _ = store.forget(&key).await;
    }
}

fn primary_store() -> &'static str {
    if laravel::config().app.env == Environment::Testing {
        "memory"
    } else {
        "redis"
    }
}

async fn increment_in(store: &str, key: &str) -> laravel::Result<i64> {
    cache::store(store)?.increment_or_add(key, 1, 60.seconds()).await
}

fn warn_degraded(error: &laravel::Error) {
    static ONCE: OnceLock<()> = OnceLock::new();

    if ONCE.set(()).is_ok() {
        tracing::warn!(
            %error,
            "login rate limiting fell back to the in-memory cache because Redis is unavailable"
        );
    }
}
