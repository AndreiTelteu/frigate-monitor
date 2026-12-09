use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("sync_cursors", |table| {
            table.foreign_id("server_id").references("frigate_servers").cascade_on_delete();
            table.string("camera");
            table.double("last_event_ts").nullable();
            table.timestamp("last_full_sync_at").nullable();

            table.primary(["server_id", "camera"]);
        })
        .await
}
