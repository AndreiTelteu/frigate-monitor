use laravel::config::app::Environment;
use laravel::foundation::ApplicationBuilder;
use laravel::time::ToSpan;
use laravel::{Application, inertia, model};

use crate::http::middleware::{HandleInertiaRequests, example_middleware, request_metrics};
use crate::models::User;
use crate::routes;
use crate::sync::worker;

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_migrations(laravel::db::migrations!("database/migrations"))
        .with_schema(laravel::db::schema!("database/schema"))
        .with_auth(|auth, _| {
            auth.session::<model::Users<User>>();
        })
        .with_routing(|routing, _| {
            routing
                .web(routes::web::routes)
                .channels(routes::channels::routes)
                .health("/up");
        })
        .with_middleware(|middleware, _| {
            // Timing every request feeds `/metrics` and installs the correlation ID the Frigate
            // client forwards, so it is global: the JSON feed and the page routes both need it.
            middleware.append(request_metrics);

            // nginx forwards the JWT byte for byte to Frigate, so this one cookie stays plaintext;
            // every other cookie remains encrypted.
            middleware.replace(laravel::cookie::EncryptCookies::except(["frigate_token"]));

            middleware.web(|web| {
                web.append(inertia::middleware(HandleInertiaRequests))
                    .append(example_middleware);
            });
        })
        .with_ticks(|ticks, config| {
            // Ticks never run in tests, and this second gate keeps the worker out of any test or
            // CI process that does start the server (`APP_ENV=testing`), so `cargo test` never
            // calls the live NVR.
            if config.app.env == Environment::Testing {
                return;
            }

            ticks
                .every(worker::CYCLE_INTERVAL_SECONDS.seconds(), worker::run_cycle)
                .name("sync-worker")
                .when(|host| host.is_server())
                .immediately();
        })
}

pub fn create() -> Application {
    configure().create()
}
