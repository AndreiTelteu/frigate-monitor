use laravel::db::{self, FromRow, values};
use laravel::time::Timestamp;

/// How far the per-camera event sync has read. The table's key is `(server_id, camera)`, which
/// the model macro does not express, so this is a plain row type over the query builder.
#[derive(Debug, Clone, FromRow)]
pub struct SyncCursor {
    pub server_id: u64,
    pub camera: String,
    pub last_event_ts: Option<f64>,
    pub last_full_sync_at: Option<Timestamp>,
}

pub async fn find(server_id: u64, camera: &str) -> laravel::Result<Option<SyncCursor>> {
    db::table("sync_cursors")
        .filter(db::col("server_id").eq(server_id) & db::col("camera").eq(camera))
        .first()
        .await
}

pub async fn advance(server_id: u64, camera: &str, last_event_ts: f64) -> laravel::Result<u64> {
    db::table("sync_cursors")
        .upsert(
            values! {
                server_id: server_id,
                camera: camera,
                last_event_ts: last_event_ts,
            },
            ["server_id", "camera"],
            ["last_event_ts"],
        )
        .await
}

pub async fn mark_full_sync(server_id: u64, camera: &str) -> laravel::Result<u64> {
    db::table("sync_cursors")
        .upsert(
            values! {
                server_id: server_id,
                camera: camera,
                last_full_sync_at: laravel::now().timestamp(),
            },
            ["server_id", "camera"],
            ["last_full_sync_at"],
        )
        .await
}
