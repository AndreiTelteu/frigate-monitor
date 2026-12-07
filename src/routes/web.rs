use laravel::http::middleware::PreventRequestForgery;
use laravel::prelude::*;

use crate::http::handlers::events;

pub fn routes(route: &mut Router) {
    route.get("/", events::index);
    route.get("/events", events::index);
    route.inertia("/about", "About");

    route
        .fallback(async || laravel::abort(404))
        .without_middleware::<PreventRequestForgery>();
}
