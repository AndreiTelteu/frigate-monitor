pub mod events;
pub mod export;
pub mod health;
pub mod live;
pub mod playback;
pub mod stream;
pub mod timeline;

use laravel::prelude::*;
use serde_json::json;

/// `GET /api/version` — what the framework reports, for a client that wants to know whether the
/// server it is talking to is the build it expects.
pub async fn version() -> Json<serde_json::Value> {
    Json(json!({ "laravel": laravel::VERSION }))
}
