use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("tags", |table| {
            table.id();
            table.foreign_id("server_id").references("frigate_servers").cascade_on_delete();
            table.string("name");
            table.string("color").nullable();

            table.unique(["server_id", "name"]);
        })
        .await?;

    tx.schema()
        .create("event_tags", |table| {
            table.text("event_id");
            table.foreign_id("tag_id");

            table.foreign(["event_id"]).references("events", ["id"]).cascade_on_delete();
            table.foreign(["tag_id"]).references("tags", ["id"]).cascade_on_delete();
            table.primary(["event_id", "tag_id"]);
        })
        .await
}
