//! Web Push: the browser's subscription, and the picture a notification shows.
//!
//! A notification's `image` is fetched by the operating system, which sends no session and no
//! Frigate cookie. The page therefore names a signed, expiring URL on this app, and this app
//! fetches the picture from Frigate with its own credentials.

use laravel::http::NoContent;
use laravel::prelude::*;
use laravel_webpush::HasPushSubscriptions;

use crate::frigate;
use crate::models::User;

#[laravel::input]
pub struct PushKeys {
    #[validate(required)]
    pub p256dh: String,
    #[validate(required)]
    pub auth: String,
}

#[laravel::input]
#[validate(authenticated)]
pub struct NewPushSubscription {
    #[validate(required, max_length(1024))]
    pub endpoint: String,
    pub keys: PushKeys,
}

#[laravel::input]
#[validate(authenticated)]
pub struct EndedPushSubscription {
    #[validate(required, max_length(1024))]
    pub endpoint: String,
}

/// `POST /push-subscriptions` — remember this browser. Sending it again only refreshes its keys.
pub async fn store(
    Authenticated(user): Authenticated<User>,
    Valid(form): Valid<NewPushSubscription>,
) -> laravel::Result<NoContent> {
    user.update_push_subscription(&form.endpoint, Some(&form.keys.p256dh), Some(&form.keys.auth), None)
        .await?;

    Ok(NoContent)
}

/// `DELETE /push-subscriptions` — forget this browser.
pub async fn destroy(
    Authenticated(user): Authenticated<User>,
    Valid(form): Valid<EndedPushSubscription>,
) -> laravel::Result<NoContent> {
    user.delete_push_subscription(&form.endpoint).await?;

    Ok(NoContent)
}

/// `GET /push/events/{event}/image` — behind a signature instead of a login.
pub async fn image(Params(id): Params<String>) -> laravel::Result<Response> {
    let client = frigate::shared().map_err(|_| laravel::abort(503))?;
    let image = client.event_image(&id).await.map_err(|_| laravel::abort(404))?;

    Ok(image
        .bytes
        .into_response()
        .with_header("content-type", image.content_type)
        .with_header("cache-control", "private, max-age=86400"))
}
