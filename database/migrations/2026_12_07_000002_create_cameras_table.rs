use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("cameras", |table| {
            table.id();
            table.foreign_id("server_id").references("frigate_servers").cascade_on_delete();
            table.string("name");
            table.string("friendly_name").nullable();
            table.boolean("enabled").default(true);
            table.integer("width").nullable();
            table.integer("height").nullable();
            table.jsonb("zones").default("[]");
            table.jsonb("labels").default("[]");
            table.timestamps();

            table.unique(["server_id", "name"]);
        })
        .await
}
