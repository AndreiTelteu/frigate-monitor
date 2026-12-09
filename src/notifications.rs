//! The push a household member gets when the NVR sees something new.

use laravel::notification;
use laravel::task;
use laravel::time::ToSpan;
use laravel::url;
use laravel_webpush::{WebPush, WebPushMessage};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::frigate::Event as FrigateEvent;
use crate::http::handlers::push;
use crate::models::{Camera, User};

/// An event older than this was found by catching up, not by something happening now.
const FRESH_SECONDS: f64 = 10.0 * 60.0;

/// A push the service holds for a phone that is off is stale after this many seconds.
const TTL_SECONDS: u32 = 15 * 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventDetected {
    pub event_id: String,
    pub camera: String,
    pub label: String,
    pub sub_label: Option<String>,
}

#[notification]
impl EventDetected {
    #[via(WebPush)]
    fn webpush(&self, _user: &User) -> laravel::Result<WebPushMessage> {
        let image = url::temporary_signed_route(push::image, 1.day(), &self.event_id)?;

        Ok(WebPushMessage::create()
            .title(self.title())
            .body(&self.camera)
            .icon("/icons/icon-192.png")
            .image(image)
            .tag(&self.event_id)
            .data(json!({ "url": format!("/events/{}", self.event_id) }))
            .ttl(TTL_SECONDS))
    }
}

impl EventDetected {
    fn title(&self) -> String {
        match self.sub_label.as_deref().filter(|name| !name.is_empty()) {
            Some(name) => format!("{} ({name})", label_name(&self.label)),
            None => label_name(&self.label),
        }
    }
}

/// Frigate's labels are English identifiers; the household reads Romanian.
fn label_name(label: &str) -> String {
    match label {
        "person" => "Persoană",
        "car" => "Mașină",
        "truck" => "Camion",
        "motorcycle" => "Motocicletă",
        "bicycle" => "Bicicletă",
        "bus" => "Autobuz",
        "dog" => "Câine",
        "cat" => "Pisică",
        "bird" => "Pasăre",
        "horse" => "Cal",
        "package" => "Colet",
        "face" => "Față",
        "license_plate" => "Număr de înmatriculare",
        other => return other.replace('_', " "),
    }
    .to_owned()
}

/// Tell everyone with a subscribed browser about events first seen in this sync cycle, without
/// making the cycle wait for the push services.
pub fn announce(server_id: u64, events: Vec<FrigateEvent>) {
    let now = laravel::now().timestamp().as_second() as f64;
    let fresh: Vec<_> = events
        .into_iter()
        .filter(|event| !event.false_positive.unwrap_or(false) && now - event.start_time <= FRESH_SECONDS)
        .collect();

    if fresh.is_empty() {
        return;
    }

    if let Err(error) = task::background(async move { send(server_id, fresh).await }) {
        tracing::warn!(%error, "could not start the push notifications");
    }
}

pub async fn send(server_id: u64, events: Vec<FrigateEvent>) -> laravel::Result<()> {
    let users = User::all().await?;
    let cameras = Camera::query().filter(Camera::server_id.eq(server_id)).get().await?;

    for event in events {
        let enabled = cameras
            .iter()
            .find(|camera| camera.name == event.camera)
            .is_none_or(|camera| camera.enabled);

        if !enabled {
            continue;
        }

        let camera = cameras
            .iter()
            .find(|camera| camera.name == event.camera)
            .and_then(|camera| camera.friendly_name.clone())
            .unwrap_or_else(|| event.camera.clone());

        notification::to(users.as_slice())
            .queue(EventDetected {
                event_id: event.id,
                camera,
                label: event.label,
                sub_label: event.sub_label,
            })
            .await?;
    }

    Ok(())
}
