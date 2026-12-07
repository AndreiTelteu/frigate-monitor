//! The saved filters behind `Events/Index`'s view dropdown.
//!
//! A saved view stores the URL's filter object, not a copy of the filter form: the keys are the
//! query-string names [`parse_filters`] reads and the values are what the URL carries. Saving runs
//! that object back through the same parser, and a view's `query` is rebuilt from the stored
//! object, so the dropdown navigates to a URL the feed reads exactly like the one it was saved
//! from. A malformed object is rejected with the app's `422` envelope under `filters`.
//!
//! Views belong to the user who saved them. Every read and write is scoped by `user_id`; another
//! user's view is not listed, applied, renamed or deleted, and a write that names it answers `404`
//! rather than revealing that it exists.

use laravel::db::col;
use laravel::model::{create, update};
use laravel::prelude::*;
use laravel::validation::InvalidInput;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::http::handlers::event_feed::parse_filters;
use crate::models::event::{DEFAULT_LIMIT, Filters, Sort};
use crate::models::{SavedView, User};

/// The query parameters that carry a list; each value becomes one repeated parameter.
const LIST_NAMES: [&str; 5] = ["cameras", "labels", "sub_labels", "zones", "recognized_license_plate"];
const NUMBER_NAMES: [&str; 6] = ["after", "before", "min_score", "max_score", "min_length", "max_length"];
const FLAG_NAMES: [&str; 2] = ["has_clip", "in_progress"];
const TEXT_NAMES: [&str; 2] = ["q", "sort"];

/// `GET /api/saved-views` — the caller's views, in the order the dropdown shows them.
pub async fn index(Authenticated(user): Authenticated<User>) -> laravel::Result<Json<Value>> {
    let views = for_user(user.id).await?;

    Ok(Json(json!({ "views": views })))
}

/// `POST /api/saved-views` — save the current filters under a name.
pub async fn store(Authenticated(user): Authenticated<User>, Valid(form): Valid<NewView>) -> laravel::Result<Response> {
    let name = form.name.trim();
    ensure_name_free(user.id, name, None).await?;

    let filters = match form.filters.as_ref() {
        Some(value) => read_filters(value)?,
        None => Filters::default(),
    };
    let view = create!(SavedView {
        user_id: user.id,
        name: name.to_owned(),
        filters: url_filters(&filters),
    })
    .await?;

    Ok(Json(json!({ "view": ViewItem::from(view) }))
        .into_response()
        .with_status(StatusCode::CREATED))
}

/// `PUT /api/saved-views/{view}` — rename it, replace its filters, or both.
pub async fn update(
    Authenticated(user): Authenticated<User>,
    Params(id): Params<u64>,
    Valid(form): Valid<UpdateView>,
) -> laravel::Result<Response> {
    let mut view = own(user.id, id).await?;
    let name = form.name.as_deref().map(str::trim).filter(|name| !name.is_empty());

    if name.is_none() && form.filters.is_none() {
        return Err(invalid("name", "Send a new name, new filters, or both."));
    }

    let name = match name {
        Some(name) => {
            ensure_name_free(user.id, name, Some(view.id)).await?;
            name.to_owned()
        }
        None => view.name.clone(),
    };
    let filters = match form.filters.as_ref() {
        Some(value) => url_filters(&read_filters(value)?),
        None => view.filters.clone(),
    };

    update!(view { name, filters }).await?;

    Ok(Json(json!({ "view": ViewItem::from(view) })).into_response())
}

/// `DELETE /api/saved-views/{view}` — remove the saved filters. Events are a different table and
/// are not touched.
pub async fn destroy(Authenticated(user): Authenticated<User>, Params(id): Params<u64>) -> laravel::Result<Response> {
    own(user.id, id).await?.delete().await?;

    Ok(StatusCode::NO_CONTENT.into_response())
}

/// The caller's views, in the dropdown's order.
pub(crate) async fn for_user(user_id: u64) -> laravel::Result<Vec<ViewItem>> {
    let views: Vec<SavedView> = SavedView::query()
        .filter(SavedView::user_id.eq(user_id))
        .order_by(col("name").asc())
        .order_by(col("id").asc())
        .get()
        .await?;

    Ok(views.into_iter().map(ViewItem::from).collect())
}

/// One row as the page and the JSON list send it. `filters` is the stored URL object and `query`
/// is the URL the dropdown navigates to, both built here so the client never composes either.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewItem {
    id: u64,
    name: String,
    filters: Value,
    query: String,
    created_at: i64,
}

impl From<SavedView> for ViewItem {
    fn from(view: SavedView) -> Self {
        let query = query_of(&view.filters).unwrap_or_default();

        Self {
            id: view.id,
            name: view.name,
            filters: view.filters,
            query,
            created_at: view.created_at.as_second(),
        }
    }
}

#[laravel::input]
#[validate(authenticated)]
pub struct NewView {
    #[validate(required, max_length(80))]
    pub name: String,
    /// The URL's filter object; omitted saves "all events".
    pub filters: Option<Value>,
}

#[laravel::input]
#[validate(authenticated)]
pub struct UpdateView {
    #[validate(max_length(80))]
    pub name: Option<String>,
    /// Omitted keeps the stored filters; `{}` clears them back to "all events".
    pub filters: Option<Value>,
}

/// A view of the caller's own, or a `404` that does not distinguish "missing" from "someone
/// else's".
async fn own(user_id: u64, id: u64) -> laravel::Result<SavedView> {
    match SavedView::query()
        .filter(SavedView::id.eq(id))
        .filter(SavedView::user_id.eq(user_id))
        .first()
        .await?
    {
        Some(view) => Ok(view),
        None => Err(laravel::abort(404)),
    }
}

/// Names are unique per user. The check ignores `ignore` so a rename that keeps its own name is
/// not a duplicate of itself.
async fn ensure_name_free(user_id: u64, name: &str, ignore: Option<u64>) -> laravel::Result<()> {
    let mut query = SavedView::query()
        .filter(SavedView::user_id.eq(user_id))
        .filter(SavedView::name.eq(name));

    if let Some(id) = ignore {
        query = query.filter(SavedView::id.ne(id));
    }

    if query.exists().await? {
        return Err(invalid(
            "name",
            format!("You already have a saved view named \"{name}\"."),
        ));
    }

    Ok(())
}

/// The submitted URL object, read by the same parser as `?…` on `GET /events`.
fn read_filters(value: &Value) -> laravel::Result<Filters> {
    let query = match query_of(value) {
        Ok(query) => query,
        Err(message) => return Err(invalid("filters", message)),
    };

    match parse_filters(&query) {
        Ok(filters) => Ok(filters),
        Err(details) => {
            let mut errors = InvalidInput::new();

            for (field, messages) in details {
                for message in messages {
                    errors.add(format!("filters.{field}"), message);
                }
            }

            Err(errors.into())
        }
    }
}

/// The filters as the request parameters a view stores: only what differs from the defaults, so a
/// view of "all events" is `{}` and every stored key is one the URL can carry.
fn url_filters(filters: &Filters) -> Value {
    let mut object = Map::new();

    list(&mut object, "cameras", &filters.cameras);
    list(&mut object, "labels", &filters.labels);
    list(&mut object, "sub_labels", &filters.sub_labels);
    list(&mut object, "zones", &filters.zones);
    list(
        &mut object,
        "recognized_license_plate",
        &filters.recognized_license_plates,
    );

    number(&mut object, "after", filters.after);
    number(&mut object, "before", filters.before);
    number(&mut object, "min_score", filters.min_score);
    number(&mut object, "max_score", filters.max_score);
    number(&mut object, "min_length", filters.min_length);
    number(&mut object, "max_length", filters.max_length);

    if let Some(value) = filters.has_clip {
        object.insert("has_clip".to_owned(), json!(value));
    }
    if let Some(value) = filters.in_progress {
        object.insert("in_progress".to_owned(), json!(value));
    }
    if let Some(value) = &filters.q {
        object.insert("q".to_owned(), json!(value));
    }
    if filters.sort != Sort::default() {
        object.insert("sort".to_owned(), json!(filters.sort.as_str()));
    }
    if filters.limit != DEFAULT_LIMIT {
        object.insert("limit".to_owned(), json!(filters.limit));
    }

    Value::Object(object)
}

fn list(object: &mut Map<String, Value>, name: &str, values: &[String]) {
    if !values.is_empty() {
        object.insert(name.to_owned(), json!(values));
    }
}

fn number(object: &mut Map<String, Value>, name: &str, value: Option<f64>) {
    if let Some(value) = value {
        object.insert(name.to_owned(), json!(value));
    }
}

/// The stored object back as the query string the page navigates to. Values may be the text the
/// URL carries or their JSON types; a key the parser doesn't read is rejected, because a saved
/// view is a closed schema rather than a URL that may carry extra parameters.
fn query_of(value: &Value) -> Result<String, String> {
    let Some(object) = value.as_object() else {
        return Err("The filters must be an object of URL parameters.".to_owned());
    };

    if let Some(name) = object.keys().find(|name| !is_parameter(name)) {
        return Err(format!("The `{name}` filter is not a supported URL parameter."));
    }

    let mut parts: Vec<String> = Vec::new();

    for name in LIST_NAMES {
        match object.get(name) {
            None | Some(Value::Null) => {}
            Some(Value::Array(items)) => {
                for item in items {
                    let text =
                        scalar(item).ok_or_else(|| format!("The `{name}` filter must be a list of text values."))?;
                    parts.push(pair(name, &text));
                }
            }
            Some(item) => {
                let text = scalar(item).ok_or_else(|| format!("The `{name}` filter must be a list of text values."))?;
                parts.push(pair(name, &text));
            }
        }
    }

    for name in NUMBER_NAMES.into_iter().chain(FLAG_NAMES) {
        if let Some(item) = object.get(name)
            && !item.is_null()
        {
            let text = scalar(item).ok_or_else(|| format!("The `{name}` filter must be a single value."))?;
            parts.push(pair(name, &text));
        }
    }

    for name in TEXT_NAMES {
        if let Some(item) = object.get(name)
            && !item.is_null()
        {
            let text = scalar(item).ok_or_else(|| format!("The `{name}` filter must be a single value."))?;
            parts.push(pair(name, &text));
        }
    }

    if let Some(item) = object.get("limit")
        && !item.is_null()
    {
        let text = match item {
            Value::Number(number) => number.to_string(),
            Value::String(text) if !text.trim().is_empty() => text.trim().to_owned(),
            _ => return Err("The `limit` filter must be a whole number.".to_owned()),
        };
        parts.push(pair("limit", &text));
    }

    Ok(parts.join("&"))
}

fn pair(name: &str, value: &str) -> String {
    format!("{name}={}", encode(value))
}

fn is_parameter(name: &str) -> bool {
    LIST_NAMES.contains(&name)
        || NUMBER_NAMES.contains(&name)
        || FLAG_NAMES.contains(&name)
        || TEXT_NAMES.contains(&name)
        || name == "limit"
}

/// The text a URL parameter would carry, or `None` when the value cannot be one.
fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let text = text.trim();

            (!text.is_empty()).then(|| text.to_owned())
        }
        Value::Number(number) => number.as_f64().filter(|value| value.is_finite()).map(number_text),
        Value::Bool(flag) => Some(if *flag { "1" } else { "0" }.to_owned()),
        _ => None,
    }
}

/// Integral floats are written the way the URL wrote them (`1700000000`, not `1700000000.0`).
fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{value:.0}")
    } else {
        value.to_string()
    }
}

/// Percent-encode one query component, the inverse of `event_feed::decode`.
fn encode(value: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";

    let mut encoded = String::with_capacity(value.len());

    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char);
            }
            _ => {
                encoded.push('%');
                encoded.push(HEX[(byte >> 4) as usize] as char);
                encoded.push(HEX[(byte & 0x0f) as usize] as char);
            }
        }
    }

    encoded
}

fn invalid(field: &str, message: impl Into<String>) -> laravel::Error {
    InvalidInput::new().with(field, message).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_stores_only_what_the_url_would_carry() {
        let filters = Filters {
            cameras: vec!["curte".to_owned(), "gradina".to_owned()],
            labels: vec!["person".to_owned()],
            after: Some(1_700_000_000.0),
            has_clip: Some(true),
            q: Some("gate door".to_owned()),
            sort: Sort::DateAsc,
            limit: 100,
            ..Filters::default()
        };

        assert_eq!(
            url_filters(&filters),
            json!({
                "cameras": ["curte", "gradina"],
                "labels": ["person"],
                "after": 1_700_000_000.0,
                "has_clip": true,
                "q": "gate door",
                "sort": "date_asc",
                "limit": 100,
            })
        );
        assert_eq!(url_filters(&Filters::default()), json!({}));
    }

    #[test]
    fn a_stored_object_becomes_the_query_the_parser_reads() {
        let object = json!({
            "cameras": ["curte", "gradina"],
            "q": "gate door & keys",
            "has_clip": "1",
            "min_score": "0.5",
        });

        let query = query_of(&object).expect("a valid query");
        let parsed = parse_filters(&query).expect("the app's parser accepts its own vocabulary");

        assert_eq!(parsed.cameras, ["curte", "gradina"]);
        assert_eq!(parsed.q.as_deref(), Some("gate door & keys"));
        assert_eq!(parsed.has_clip, Some(true));
        assert_eq!(parsed.min_score, Some(0.5));
        assert_eq!(
            query_of(&json!([])).unwrap_err(),
            "The filters must be an object of URL parameters."
        );
    }

    #[test]
    fn the_query_escapes_values_the_url_cannot_carry_raw() {
        assert_eq!(encode("gate door&keys=1"), "gate%20door%26keys%3D1");
        assert_eq!(encode("curte"), "curte");
    }
}
