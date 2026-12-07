use laravel::db::{self, values};
use laravel::model::model;
use laravel::time::Timestamp;
use serde_json::{Value, json};

use crate::frigate::Event as FrigateEvent;

/// The local read model of one Frigate event.
///
/// `search` is a generated `tsvector` and stays out of the model. `started_at` is generated too,
/// but is read here for day-bucketed reporting; writes go through [`upsert`], which never names
/// a generated column.
#[model]
pub struct Event {
    pub id: String,
    pub server_id: u64,
    pub camera: String,
    pub label: String,
    pub sub_label: Option<String>,
    pub zones: Value,
    /// Epoch seconds, exactly as Frigate reports them.
    pub start_time: f64,
    pub end_time: Option<f64>,
    pub started_at: Timestamp,
    pub top_score: Option<f64>,
    pub false_positive: bool,
    pub has_clip: bool,
    pub has_snapshot: bool,
    pub plus_id: Option<String>,
    #[column("box")]
    pub bounding_box: Option<Value>,
    pub data: Value,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

/// Insert new events and refresh the ones that already exist, in one
/// `INSERT ... ON CONFLICT (id) DO UPDATE` statement.
///
/// Unmatched Frigate fields survive in `data`, because it is stored as the serialized event blob.
pub async fn upsert(server_id: u64, events: &[FrigateEvent]) -> laravel::Result<u64> {
    let now = laravel::now().timestamp();

    let rows: Vec<_> = events
        .iter()
        .map(|event| {
            values! {
                id: event.id.clone(),
                server_id: server_id,
                camera: event.camera.clone(),
                label: event.label.clone(),
                sub_label: event.sub_label.clone(),
                zones: json!(event.zones),
                start_time: event.start_time,
                end_time: event.end_time,
                top_score: event.top_score,
                false_positive: event.false_positive.unwrap_or(false),
                has_clip: event.has_clip,
                has_snapshot: event.has_snapshot,
                plus_id: event.plus_id.clone(),
                "box": event.bounding_box.as_ref().map(|bounding_box| json!(bounding_box)),
                data: data_blob(event),
                created_at: now,
                updated_at: now,
            }
        })
        .collect();

    db::table("events")
        .upsert(
            rows,
            ["id"],
            [
                "server_id",
                "camera",
                "label",
                "sub_label",
                "zones",
                "start_time",
                "end_time",
                "top_score",
                "false_positive",
                "has_clip",
                "has_snapshot",
                "plus_id",
                "box",
                "data",
                "updated_at",
            ],
        )
        .await
}

fn data_blob(event: &FrigateEvent) -> Value {
    event.data.as_ref().map(|data| json!(data)).unwrap_or_else(|| json!({}))
}
