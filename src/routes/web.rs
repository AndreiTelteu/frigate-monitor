use laravel::auth::Authenticate;
use laravel::http::middleware::PreventRequestForgery;
use laravel::inertia::{self, Page};
use laravel::prelude::*;

use crate::http::handlers::{api, auth, events, live, timeline};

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
        route.get("/live", live::index);

        // Placeholder so the primary navigation never 404s; the page ships with PBI 025.
        route.inertia("/settings", "Settings/Index");

        route.get("/_design", design_reference);

        // The JSON feed lives here, not in the `api` group: the framework's session guard is a web
        // guard, so an `api` route has no session to authenticate against and every request would
        // fail. These are same-origin reads for the signed-in browser, so they belong to the web
        // stack. Only GET is exposed, so CSRF is not in play.
        route.get("/api/version", api::version);
        route.get("/api/events", api::events::index);
        route.get("/api/events/{event}/playback", api::playback::show);
        route.get("/api/live/cameras", api::live::index);
        route.get("/api/timeline", api::timeline::index);
        route.get("/api/health", api::health::show);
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
