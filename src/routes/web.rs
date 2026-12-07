use laravel::auth::Authenticate;
use laravel::http::middleware::PreventRequestForgery;
use laravel::inertia::{self, Page};
use laravel::prelude::*;

use crate::http::handlers::{auth, events, timeline};

pub fn routes(route: &mut Router) {
    route.get("/login", auth::show_login);
    route.post("/login", auth::login);

    route.middleware(Authenticate).group(|route| {
        route.post("/logout", auth::logout);
        route.post("/auth/refresh", auth::refresh);

        route.get("/", events::index);
        route.get("/events", events::index);
        // Minimal destination for the grid cards; replaced by the detail page in PBI 016/019.
        route.inertia("/events/{event}", "Events/Show");
        route.inertia("/about", "About");

        route.get("/timeline", timeline::index);

        // Placeholders so the primary navigation never 404s; each page ships with its own PBI.
        route.inertia("/live", "Live/Index");
        route.inertia("/settings", "Settings/Index");

        route.get("/_design", design_reference);
    });

    route
        .fallback(async || laravel::abort(404))
        .without_middleware::<PreventRequestForgery>();
}

/// Dev-only primitive gallery. The check runs on the server for every request, so a
/// production deployment (`APP_ENV=production`) answers 404 instead of shipping the page.
async fn design_reference() -> laravel::Result<Page> {
    if laravel::config().app.env.is_production() {
        return Err(laravel::abort(404));
    }

    Ok(inertia::render("Design/Index", ()))
}
