use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    // The default feed sorts every camera by time. The existing indexes cannot serve that walk:
    // (server_id, camera, start_time) is ordered by camera first, and the partial (server_id) index
    // only covers in-progress events. Without this index the unfiltered view reads all of a
    // server's rows and sorts them, which is fine at 10k events and not at 5M.
    tx.query("CREATE INDEX events_server_id_start_time_index ON events (server_id, start_time DESC)")
        .statement()
        .await?;

    Ok(())
}
