use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("event_notes", |table| {
            table.id();
            table.foreign_id("server_id").references("frigate_servers").cascade_on_delete();
            table.text("event_id");
            table.foreign_id("user_id").nullable().references("users").null_on_delete();
            table.text("body");
            table.timestamp("created_at").use_current();

            table.foreign(["event_id"]).references("events", ["id"]).cascade_on_delete();
            table.index("event_id");
        })
        .await
}
