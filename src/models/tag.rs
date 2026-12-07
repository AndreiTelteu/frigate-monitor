use laravel::db::{self, col, values};
use laravel::model::{FoundOrCreated, create, model};

#[model]
pub struct Tag {
    pub id: u64,
    pub server_id: u64,
    pub name: String,
    pub color: Option<String>,
}

/// Every tag of one server, ordered the way the review page's selector lists them.
pub async fn catalogue(server_id: u64) -> laravel::Result<Vec<Tag>> {
    Tag::query()
        .filter(Tag::server_id.eq(server_id))
        .order_by(col("name").asc())
        .get()
        .await
}

/// The server's tag with this name, inserted when it does not exist yet.
///
/// Tags are shared across events, so a reviewer typing an existing name gets the same row (and its
/// colour) instead of a duplicate. The `(server_id, name)` unique index makes a concurrent create
/// resolve to the winning row as well.
pub async fn find_or_create(server_id: u64, name: &str, color: Option<&str>) -> laravel::Result<(Tag, bool)> {
    let outcome = Tag::first_or_create(
        Tag::server_id.eq(server_id) & Tag::name.eq(name),
        create!(Tag {
            color: color.map(str::to_owned),
            ..
        }),
    )
    .found_or_created()
    .await?;

    Ok(match outcome {
        FoundOrCreated::Created(tag) => (tag, true),
        FoundOrCreated::Found(tag) => (tag, false),
    })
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
