use laravel::db::{self, values};
use laravel::model::model;

#[model]
pub struct Tag {
    pub id: u64,
    pub server_id: u64,
    pub name: String,
    pub color: Option<String>,
}

/// The `event_tags` pivot has a composite key, so it is written through the query builder.
pub async fn attach(event_id: &str, tag_id: u64) -> laravel::Result<u64> {
    db::table("event_tags")
        .insert_or_ignore(values! { event_id: event_id, tag_id: tag_id })
        .await
}

pub async fn detach(event_id: &str, tag_id: u64) -> laravel::Result<u64> {
    db::table("event_tags")
        .filter(db::col("event_id").eq(event_id) & db::col("tag_id").eq(tag_id))
        .delete()
        .await
}
