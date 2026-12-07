use laravel::prelude::*;
use serde_json::json;

use crate::http::handlers::api;

pub fn routes(route: &mut Router) {
    route.get("/version", async || Json(json!({ "laravel": laravel::VERSION })));
    route.get("/events", api::events::index);
    route.get("/events/{event}/playback", api::playback::show);
    route.get("/timeline", api::timeline::index);
    route.get("/health", api::health::show);

    route.fallback(async || laravel::abort(404));
}
