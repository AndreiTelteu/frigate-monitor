//! The write path behind the review page's notes and tags panels.
//!
//! Both resources are local annotations: nothing here talks to Frigate, and deleting the cached
//! event cascades them away. Writes are scoped to the event in the URL, and notes additionally to
//! their author — the application has no admin role, so a note that isn't yours cannot be deleted
//! (a repeated or foreign delete simply matches no row and still answers `204`, which keeps the
//! panel's optimistic rollback from needing a special case).

use laravel::prelude::*;
use laravel::validation::InvalidInput;
use serde_json::json;

use crate::http::handlers::events::{NoteItem, TagItem};
use crate::models::event::Event;
use crate::models::{EventNote, Tag, User, tag};

pub mod notes {
    use laravel::validation::ValidRequest;

    use super::*;

    /// The panel's note form. The body is the only field a request may write.
    #[laravel::input]
    #[validate(authenticated)]
    pub struct NewNote {
        #[validate(required, max_length(4000))]
        pub body: String,
    }

    /// `POST /api/events/{event}/notes`.
    pub async fn store(
        Authenticated(user): Authenticated<User>,
        Params(event_id): Params<String>,
        input: ValidRequest<NewNote>,
    ) -> laravel::Result<Response> {
        let (form, request) = input.into_parts();
        let event = event(&event_id).await?;
        let note = EventNote::add(event.server_id, &event.id, user.id, form.body.trim()).await?;

        audit(&request, user.id, &event.id, "event.note.create", "note", note.id);

        Ok(Json(json!({ "note": NoteItem::for_viewer(note, user.id) }))
            .into_response()
            .with_status(StatusCode::CREATED))
    }

    /// `DELETE /api/events/{event}/notes/{note}`. Idempotent, and limited to the author's notes.
    pub async fn destroy(
        Authenticated(user): Authenticated<User>,
        Params((event_id, note_id)): Params<(String, u64)>,
        request: Request,
    ) -> laravel::Result<Response> {
        EventNote::delete_own(&event_id, note_id, user.id).await?;

        audit(&request, user.id, &event_id, "event.note.delete", "note", note_id);

        Ok(StatusCode::NO_CONTENT.into_response())
    }
}

pub mod tags {
    use laravel::validation::ValidRequest;

    use super::*;

    /// Attach a tag by id, or attach a new one by name. `color` only applies when the name does not
    /// exist yet: an existing tag keeps the colour the first reviewer gave it.
    #[laravel::input]
    #[validate(authenticated)]
    pub struct AttachTag {
        pub tag_id: Option<u64>,
        #[validate(max_length(64))]
        pub name: Option<String>,
        #[validate(hex_color)]
        pub color: Option<String>,
    }

    /// `POST /api/events/{event}/tags`.
    pub async fn store(
        Authenticated(user): Authenticated<User>,
        Params(event_id): Params<String>,
        input: ValidRequest<AttachTag>,
    ) -> laravel::Result<Response> {
        let (form, request) = input.into_parts();
        let event = event(&event_id).await?;

        let (tag, created) = match (form.tag_id, form.name) {
            (Some(tag_id), _) => (existing(event.server_id, tag_id).await?, false),
            (None, Some(name)) if !name.trim().is_empty() => {
                tag::find_or_create(event.server_id, name.trim(), form.color.as_deref()).await?
            }
            _ => {
                return Err(invalid_tag("name", "Choose a tag or enter a new tag name."));
            }
        };

        tag::attach(&event.id, tag.id).await?;

        let action = if created {
            "event.tag.create"
        } else {
            "event.tag.attach"
        };

        audit(&request, user.id, &event.id, action, "tag", tag.id);

        Ok(Json(json!({ "tag": TagItem::from(tag) }))
            .into_response()
            .with_status(StatusCode::CREATED))
    }

    /// `DELETE /api/events/{event}/tags/{tag}`. Idempotent: detaching a tag that is not attached
    /// (or no longer exists) still answers `204`.
    pub async fn destroy(
        Authenticated(user): Authenticated<User>,
        Params((event_id, tag_id)): Params<(String, u64)>,
        request: Request,
    ) -> laravel::Result<Response> {
        tag::detach(&event_id, tag_id).await?;

        audit(&request, user.id, &event_id, "event.tag.detach", "tag", tag_id);

        Ok(StatusCode::NO_CONTENT.into_response())
    }

    /// A tag may only be attached to an event of its own server, so one deployment's tags never
    /// leak into another server's events.
    async fn existing(server_id: u64, tag_id: u64) -> laravel::Result<Tag> {
        match Tag::query().filter(Tag::id.eq(tag_id)).first().await? {
            Some(tag) if tag.server_id == server_id => Ok(tag),
            Some(_) => Err(invalid_tag("tag_id", "That tag belongs to another server.")),
            None => Err(invalid_tag("tag_id", "That tag no longer exists.")),
        }
    }
}

/// A `422` with the message on the field the panel renders it under.
fn invalid_tag(field: &str, message: &str) -> laravel::Error {
    InvalidInput::new().with(field, message).into()
}

/// The event both resources write through. A missing event is a `404` before any annotation row is
/// attempted, so the foreign keys never report it as a server failure.
async fn event(event_id: &str) -> laravel::Result<Event> {
    match Event::query().filter(Event::id.eq(event_id)).first().await? {
        Some(event) => Ok(event),
        None => Err(laravel::abort(404)),
    }
}

/// Who changed what, on which event, and from where. The values themselves (a note's text, a tag's
/// name) stay out of the log; the ids are enough to follow a record.
fn audit(request: &Request, user_id: u64, event_id: &str, action: &str, subject: &'static str, subject_id: u64) {
    tracing::info!(
        user_id = user_id,
        event_id = %event_id,
        ip = %request.ip(),
        action = action,
        subject = subject,
        subject_id = subject_id,
        "event annotation changed"
    );
}
