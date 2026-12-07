use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("events", |table| {
            table.text("id").primary();
            table.foreign_id("server_id").references("frigate_servers").cascade_on_delete();
            table.string("camera");
            table.string("label");
            table.string("sub_label").nullable();
            table.jsonb("zones").default("[]");
            // Epoch seconds, float, exactly as Frigate reports them.
            table.double("start_time");
            table.double("end_time").nullable();
            table.double("top_score").nullable();
            table.boolean("false_positive").default(false);
            table.boolean("has_clip").default(false);
            table.boolean("has_snapshot").default(false);
            table.string("plus_id").nullable();
            table.jsonb("box").nullable();
            table.jsonb("data").default("{}");
            table.timestamp("created_at").use_current();
            table.timestamp("updated_at").use_current();
        })
        .await?;

    // The schema builder has no timestamptz, tsvector, GIN operator class, DESC, expression, or
    // partial index support, and this app targets PostgreSQL only, so the rest is plain SQL.
    for statement in [
        "ALTER TABLE events ADD COLUMN started_at timestamptz \
         GENERATED ALWAYS AS (to_timestamp(start_time)) STORED",
        // `simple` keeps the tsvector expression immutable; a literal configuration also keeps
        // the index usable by search queries without naming a language dictionary.
        "ALTER TABLE events ADD COLUMN search tsvector GENERATED ALWAYS AS (to_tsvector(\
         'simple', coalesce(label, '') || ' ' || coalesce(sub_label, '') || ' ' || \
         coalesce(data->>'description', '') || ' ' || \
         coalesce(data->>'recognized_license_plate', ''))) STORED",
        "CREATE INDEX events_server_id_camera_start_time_index \
         ON events (server_id, camera, start_time DESC)",
        "CREATE INDEX events_server_id_label_start_time_index \
         ON events (server_id, label, start_time DESC)",
        "CREATE INDEX events_server_id_index ON events (server_id) WHERE end_time IS NULL",
        "CREATE INDEX events_zones_gin ON events USING gin (zones jsonb_path_ops)",
        "CREATE INDEX events_data_gin ON events USING gin (data jsonb_path_ops)",
        "CREATE INDEX events_search_gin ON events USING gin (search)",
        "CREATE INDEX events_recognized_license_plate_index \
         ON events ((data->>'recognized_license_plate')) \
         WHERE data ? 'recognized_license_plate'",
    ] {
        tx.query(statement).statement().await?;
    }

    Ok(())
}
