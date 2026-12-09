use laravel::config::app::Environment;
use laravel::foundation::ApplicationBuilder;
use laravel::time::ToSpan;
use laravel::{Application, inertia, model};
use laravel_webpush::WebPushServiceProvider;

use crate::http::middleware::{HandleInertiaRequests, example_middleware, request_metrics};
use crate::models::User;
use crate::routes;
use crate::sync::worker;

laravel::db::migrations!(fn migrations = "database/migrations");

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_providers(|providers| {
            providers.add(WebPushServiceProvider);
        })
        .with_migrations(migrations())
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

            // In production the framework answers only the host in `APP_URL` and its subdomains,
            // which is a real protection against forged `Host` headers: it is what keeps generated
            // URLs from pointing somewhere else. A reverse proxy that publishes a different name
            // (a tunnel, a second interface) would get a 400, so the extra names are configuration,
            // not code. `TRUSTED_HOSTS` is a comma-separated list, and it replaces the default, so
            // the `APP_URL` host has to be in it too.
            if let Ok(hosts) = std::env::var("TRUSTED_HOSTS") {
                let hosts: Vec<String> = hosts
                    .split(',')
                    .map(str::trim)
                    .filter(|host| !host.is_empty())
                    .map(str::to_owned)
                    .collect();

                if !hosts.is_empty() {
                    middleware.trust_hosts(hosts);
                }
            }

            // The same story one layer down: behind a tunnel that terminates TLS, the request
            // reaches us over HTTP while the browser spoke HTTPS. Trusting the proxy is what makes
            // the app read `X-Forwarded-Proto` (so generated redirects stay on https) and
            // `X-Forwarded-For` (so the login limiter sees the client, not nginx).
            //
            // `TRUSTED_PROXIES` is a comma-separated list of networks, or `*` to trust whatever
            // calls us — which is right when this app is reachable only through the tunnel. Leave
            // it empty and nothing is trusted, which is the correct default for a direct exposure.
            if let Ok(proxies) = std::env::var("TRUSTED_PROXIES") {
                let proxies: Vec<String> = proxies
                    .split(',')
                    .map(str::trim)
                    .filter(|proxy| !proxy.is_empty())
                    .map(str::to_owned)
                    .collect();

                if !proxies.is_empty() {
                    middleware.trust_proxies(proxies);
                }
            }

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
