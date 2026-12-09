use laravel::inertia::{self, Props, props};
use laravel::prelude::*;
use laravel_webpush::WebPushConfig;
use serde_json::json;

pub struct HandleInertiaRequests;

impl inertia::Middleware for HandleInertiaRequests {
    async fn share(&self, request: &Request) -> laravel::Result<Props> {
        Ok(props! {
            name => laravel::config().app.name.clone(),
            status => request.session().ok().and_then(|session| session.get::<String>("status")),
            push => json!({
                "publicKey": WebPushConfig::current().public_key.filter(|key| !key.trim().is_empty()),
                "csrfToken": request.session().map(|session| session.token()).unwrap_or_default(),
                "askNow": request.session().ok().and_then(|session| session.get::<bool>("push.ask")).unwrap_or(false),
            }),
        })
    }

    fn error_page(&self) -> Option<&str> {
        Some("Error")
    }
}
