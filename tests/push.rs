//! Web Push: storing a browser's subscription, the signed notification picture, and the push a
//! new event sends. No push service is called; the notification fake records what would be sent.

use app::frigate::{Event as FrigateEvent, EventList};
use app::models::{FrigateServer, User};
use app::notifications::{self, EventDetected};
use laravel::model::create;
use laravel::notification;
use laravel::testing::prelude::*;
use laravel_webpush::HasPushSubscriptions;
use serde_json::json;

const EVENTS_LIST: &str = include_str!("fixtures/frigate/events-list.json");

const ENDPOINT: &str = "https://push.example.net/push/abc";
// The browser keys of RFC 8291 Appendix A, so the crate accepts them as a real subscription.
const P256DH: &str = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";

async fn user() -> User {
    User::factory().create().await.expect("a test user")
}

fn subscription() -> serde_json::Value {
    json!({ "endpoint": ENDPOINT, "keys": { "p256dh": P256DH, "auth": AUTH } })
}

#[laravel::test]
async fn a_signed_in_browser_subscribes_and_unsubscribes(app: Application) {
    let user = user().await;

    app.post("/push-subscriptions")
        .acting_as(&user)
        .json(subscription())
        .await
        .assert_no_content();

    assert_eq!(user.push_subscriptions().await.expect("subscriptions").len(), 1);

    // The same browser again only refreshes its row.
    app.post("/push-subscriptions")
        .acting_as(&user)
        .json(subscription())
        .await
        .assert_no_content();

    assert_eq!(user.push_subscriptions().await.expect("subscriptions").len(), 1);

    app.delete("/push-subscriptions")
        .acting_as(&user)
        .json(json!({ "endpoint": ENDPOINT }))
        .await
        .assert_no_content();

    assert!(user.push_subscriptions().await.expect("subscriptions").is_empty());
}

#[laravel::test]
async fn a_guest_cannot_subscribe(app: Application) {
    app.post("/push-subscriptions")
        .json(subscription())
        .await
        .assert_unauthorized();
}

#[laravel::test]
async fn a_subscription_that_is_not_a_url_is_refused(app: Application) {
    let user = user().await;

    let response = app
        .post("/push-subscriptions")
        .acting_as(&user)
        .json(json!({ "endpoint": "not a url", "keys": { "p256dh": P256DH, "auth": AUTH } }))
        .await;

    assert!(!response.status().is_success());
    assert!(user.push_subscriptions().await.expect("subscriptions").is_empty());
}

#[laravel::test]
async fn the_notification_picture_needs_a_signature(app: Application) {
    app.get("/push/events/1796379544.703305-lsyqwz/image")
        .await
        .assert_forbidden();
}

#[laravel::test]
async fn a_new_event_notifies_every_user_with_a_picture_link(_app: Application) -> laravel::Result<()> {
    let user = user().await;
    let server = create!(FrigateServer {
        name: "home",
        base_url: "http://cogealac.nvr:5000",
    })
    .await?;
    let event: FrigateEvent = serde_json::from_str::<EventList>(EVENTS_LIST)
        .expect("the fixture is valid")
        .into_iter()
        .next()
        .expect("an event");
    let id = event.id.clone();

    let notifications = notification::fake();

    notifications::send(server.id, vec![event]).await?;

    notifications.assert_sent_to_where::<EventDetected>(&user, |sent| sent.notification().event_id == id);

    Ok(())
}
