use laravel::console::{Console, command};
use laravel::db::col;
use laravel::notification;

use crate::models::{Event, User};
use crate::notifications::EventDetected;

/// Send the newest cached event as a push to every subscribed browser, to check the whole path
/// (keys, subscription, service worker, picture) without waiting for something to happen.
#[command("push:test")]
pub async fn test(console: &mut Console) -> laravel::Result<u8> {
    let Some(event) = Event::query().order_by(col("start_time").desc()).first().await? else {
        console.warn("There is no cached event to send; run sync:run first.");

        return Ok(1);
    };

    let users = User::all().await?;

    notification::to(users.as_slice())
        .send(EventDetected {
            event_id: event.id,
            camera: event.camera,
            label: event.label,
            sub_label: event.sub_label,
        })
        .await?;

    console.info(format!("Sent to {} user(s).", users.len()));

    Ok(0)
}
