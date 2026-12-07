//! `refresh_config`: Frigate's cameras, zones and trackable labels into the local tables.
//!
//! `/api/config` is the only place the camera list, its enabled flag, its zones and the labels it
//! tracks come from; the events API only mentions cameras that already produced an event. The
//! cycle refreshes it every 60 s and the event sync reads the *local* table, so a Frigate restart
//! or a slow config response never leaves a camera with no events being written.
//!
//! A camera that disappears from `/api/config` is kept but disabled rather than deleted: rows in
//! `events` point at the server, not the camera, and an operator restoring the camera gets the
//! same row back with its settings.

use laravel::db::{self, col, values};
use serde_json::{Value, json};

use crate::frigate::{CameraConfig, FrigateClient};
use crate::sync::Result;

/// Upsert every camera Frigate reports, disable the ones it no longer reports, and return how
/// many it reported.
pub async fn refresh(client: &FrigateClient, server_id: u64) -> Result<usize> {
    let config = client.config().await?;
    let now = laravel::now().timestamp();

    let rows: Vec<_> = config
        .cameras
        .iter()
        .map(|(name, camera)| {
            let (width, height) = detection_size(camera);

            values! {
                server_id: server_id,
                name: name.clone(),
                friendly_name: camera.name.clone(),
                enabled: camera.enabled.unwrap_or(true),
                width: width,
                height: height,
                zones: json!(camera.zones.keys().collect::<Vec<_>>()),
                labels: json!(camera.objects.as_ref().map(|objects| objects.track.clone()).unwrap_or_default()),
                created_at: now,
                updated_at: now,
            }
        })
        .collect();

    if !rows.is_empty() {
        // `friendly_name` and `enabled` are deliberately absent from the update set: once a camera
        // exists, the Settings page owns those two columns. Refreshing the config every 60 s used to
        // silently revert a rename or a hide the user had just saved.
        db::table("cameras")
            .upsert(
                rows,
                ["server_id", "name"],
                ["width", "height", "zones", "labels", "updated_at"],
            )
            .await?;
    }

    let existing: Vec<String> = db::table("cameras")
        .filter(col("server_id").eq(server_id))
        .pluck::<String>("name")
        .await?;

    for name in existing
        .iter()
        .filter(|name| !config.cameras.contains_key(name.as_str()))
    {
        db::table("cameras")
            .filter(col("server_id").eq(server_id) & col("name").eq(name.as_str()))
            .update(values! {
                enabled: false,
                updated_at: now,
            })
            .await?;
    }

    Ok(config.cameras.len())
}

/// The cameras the event sync may poll, in a stable order.
pub async fn enabled_cameras(server_id: u64) -> Result<Vec<String>> {
    Ok(db::table("cameras")
        .filter(col("server_id").eq(server_id) & col("enabled").eq(true))
        .order_by(col("name").asc())
        .pluck::<String>("name")
        .await?)
}

/// `detect.width`/`detect.height`, which live in the untyped remainder of the camera config.
fn detection_size(camera: &CameraConfig) -> (Option<i32>, Option<i32>) {
    let detect = camera.extra.get("detect");
    let dimension = |key: &str| {
        detect
            .and_then(|detect| detect.get(key))
            .and_then(Value::as_i64)
            .and_then(|value| i32::try_from(value).ok())
    };

    (dimension("width"), dimension("height"))
}
