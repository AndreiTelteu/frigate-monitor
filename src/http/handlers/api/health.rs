//! `GET /api/health`: the app's own view, without calling Frigate.
//!
//! The sync worker is the only part of the app that talks to Frigate on a schedule, so its last
//! cycle is the honest answer to "is Frigate reachable?". Probing Frigate here would duplicate
//! that work, add a request per health check, and make a monitoring loop look like load.
//!
//! Nothing secret is exposed: a server name, counts, durations, timestamps and the error message.

use laravel::prelude::*;
use serde_json::{Value, json};

use crate::sync::{state, worker};

pub async fn show() -> Json<Value> {
    let config = laravel::config();
    let health = state::Health::shared();

    Json(json!({
        "app": {
            "ok": true,
            "name": config.app.name,
            "env": config.app.env.as_str(),
        },
        "sync": {
            "servers": health.snapshot(),
        },
        "timestamp": worker::now_seconds(),
    }))
}
