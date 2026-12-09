use laravel::auth::Authenticate;
use laravel::http::middleware::ValidateSignature;
use laravel::inertia::{self, Page};
use laravel::prelude::*;

use crate::http::handlers::{
    api, auth, event_annotations, events, live, metrics, push, saved_views, settings, timeline,
};

pub fn routes(route: &mut Router) {
    route.get("/login", auth::show_login);
    route.post("/login", auth::login);

    // Fetched by the operating system for a notification's picture, so it has no session to check:
    // the signature (and its expiry) is the credential.
    route
        .get("/push/events/{event}/image", push::image)
        .middleware(ValidateSignature);

    route.middleware(Authenticate).group(|route| {
        route.post("/logout", auth::logout);
        route.post("/push-subscriptions", push::store);
        route.delete("/push-subscriptions", push::destroy);
        route.post("/auth/refresh", auth::refresh);

        route.get("/", events::index);
        route.get("/events", events::index);
        route.get("/events/{event}", events::show);
        route.inertia("/about", "About");

        route.get("/timeline", timeline::index);
        route.get("/live", live::index);

        route.get("/settings", settings::index);
        route.post("/settings/server", settings::servers::update);
        route.post("/settings/server/test", settings::server_tests::store);
        route.post("/settings/cameras/{camera}", settings::cameras::update);
        route.post("/settings/cache", settings::cache::update);
        route.post("/settings/sync", settings::sync_runs::store);

        route.get("/_design", design_reference);

        // The JSON feed lives here, not in the `api` group: the framework's session guard is a web
        // guard, so an `api` route has no session to authenticate against and every request would
        // fail. These are same-origin reads for the signed-in browser, so they belong to the web
        // stack. Only GET is exposed, so CSRF is not in play.
        route.get("/api/version", api::version);
        route.get("/api/events", api::events::index);
        route.get("/api/events/{event}/playback", api::playback::show);
        route.get("/api/events/{event}/export", api::export::show);
        route.get("/api/live/cameras", api::live::index);
        route.get("/api/timeline", api::timeline::index);
        route.get("/api/health", api::health::show);
        route.get("/api/stream", api::stream::index);

        // The notes/tags panels' write path. They live in the web group with the pages they serve,
        // so the session guard and CSRF apply as they do to every other form; the JSON responses
        // let the panels reconcile an optimistic row with what was stored.
        route.post("/api/events/{event}/notes", event_annotations::notes::store);
        route.delete("/api/events/{event}/notes/{note}", event_annotations::notes::destroy);
        route.post("/api/events/{event}/tags", event_annotations::tags::store);
        route.delete("/api/events/{event}/tags/{tag}", event_annotations::tags::destroy);

        // The view dropdown's own rows. Same web group and CSRF rules: the page writes them from
        // the signed-in browser, and every row is scoped to that user.
        route.get("/api/saved-views", saved_views::index);
        route.post("/api/saved-views", saved_views::store);
        route.put("/api/saved-views/{view}", saved_views::update);
        route.delete("/api/saved-views/{view}", saved_views::destroy);

        // Off unless `METRICS_ENABLED=true`; see the handler for why it stays behind the login.
        route.get("/metrics", metrics::show);
    });

    route.fallback(async || laravel::abort(404));
}

/// Dev-only primitive gallery. The check runs on the server for every request, so a
/// production deployment (`APP_ENV=production`) answers 404 instead of shipping the page.
async fn design_reference() -> laravel::Result<Page> {
    if laravel::config().app.env.is_production() {
        return Err(laravel::abort(404));
    }

    Ok(inertia::render("Design/Index", ()))
}
