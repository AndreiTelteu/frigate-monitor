use laravel::db::{self, col};
use laravel::model::{create, model};
use laravel::time::Timestamp;

#[model]
pub struct EventNote {
    pub id: u64,
    pub server_id: u64,
    pub event_id: String,
    pub user_id: Option<u64>,
    pub body: String,
    pub created_at: Timestamp,
}

impl EventNote {
    /// Record a note on an event for the signed-in user.
    pub async fn add(server_id: u64, event_id: &str, user_id: u64, body: &str) -> laravel::Result<EventNote> {
        create!(EventNote {
            server_id,
            event_id,
            user_id: Some(user_id),
            body,
        })
        .await
    }

    /// Delete one of the user's own notes on this event.
    ///
    /// The author is part of the filter, not a check after the fact: another user's note (or one
    /// that was already deleted) affects no row, so the caller answers `204` without revealing
    /// whether the note exists.
    pub async fn delete_own(event_id: &str, note_id: u64, user_id: u64) -> laravel::Result<u64> {
        db::table("event_notes")
            .filter(col("id").eq(note_id) & col("event_id").eq(event_id) & col("user_id").eq(user_id))
            .delete()
            .await
    }
}
