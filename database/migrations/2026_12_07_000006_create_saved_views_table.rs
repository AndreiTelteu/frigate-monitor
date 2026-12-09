use laravel::db::Transaction;

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("saved_views", |table| {
            table.id();
            table.foreign_id("user_id").references("users").cascade_on_delete();
            table.string("name");
            table.jsonb("filters").default("{}");
            table.timestamp("created_at").use_current();
        })
        .await
}
