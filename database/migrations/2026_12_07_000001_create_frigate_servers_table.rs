use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("frigate_servers", |table| {
            table.id();
            table.string("name");
            table.string("base_url");
            table.string("username").nullable();
            table.binary("password_enc").nullable();
            table.boolean("verify_tls").default(true);
            table.string("frigate_version").nullable();
            table.boolean("is_active").default(true);
            table.timestamp("last_synced_at").nullable();
            table.text("last_error").nullable();
            table.timestamps();
        })
        .await
}
