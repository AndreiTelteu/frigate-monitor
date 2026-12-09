use laravel::db::{self, col, values};
use laravel::model::model;
use laravel::time::Timestamp;
use serde::Serialize;
use serde_json::{Value, json};

use crate::frigate::Event as FrigateEvent;

/// The local read model of one Frigate event.
///
/// `search` is a generated `tsvector` and stays out of the model. `started_at` is generated too,
/// but is read here for day-bucketed reporting; writes go through [`upsert`], which never names
/// a generated column.
#[model]
pub struct Event {
    pub id: String,
    pub server_id: u64,
    pub camera: String,
    pub label: String,
    pub sub_label: Option<String>,
    pub zones: Value,
    /// Epoch seconds, exactly as Frigate reports them.
    pub start_time: f64,
    pub end_time: Option<f64>,
    pub started_at: Timestamp,
    pub top_score: Option<f64>,
    pub false_positive: bool,
    pub has_clip: bool,
    pub has_snapshot: bool,
    pub plus_id: Option<String>,
    #[column("box")]
    pub bounding_box: Option<Value>,
    pub data: Value,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

/// Sort orders the events API accepts. Every order ends on the primary key, so rows that share a
/// timestamp or a score keep a stable position across offset pages.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Sort {
    DateAsc,
    #[default]
    DateDesc,
    ScoreAsc,
    ScoreDesc,
}

impl Sort {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "date_asc" => Some(Self::DateAsc),
            "date_desc" => Some(Self::DateDesc),
            "score_asc" => Some(Self::ScoreAsc),
            "score_desc" => Some(Self::ScoreDesc),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::DateAsc => "date_asc",
            Self::DateDesc => "date_desc",
            Self::ScoreAsc => "score_asc",
            Self::ScoreDesc => "score_desc",
        }
    }
}

/// The default and maximum page size of the events feed.
pub const DEFAULT_LIMIT: u64 = 50;
pub const MAX_LIMIT: u64 = 200;

/// How `q` matches rows. The feed always tries [`Search::FullText`] first and runs
/// [`Search::Trigram`] only when the full-text pass found nothing, so a typo still reaches its
/// event without paying for a second query on every keystroke.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Search {
    FullText,
    Trigram,
}

/// A validated, normalized set of feed filters. The API layer parses the query string into this;
/// nothing here reads a URL.
#[derive(Debug, Clone, PartialEq)]
pub struct Filters {
    pub cameras: Vec<String>,
    pub labels: Vec<String>,
    pub sub_labels: Vec<String>,
    pub zones: Vec<String>,
    pub after: Option<f64>,
    pub before: Option<f64>,
    pub min_score: Option<f64>,
    pub max_score: Option<f64>,
    pub min_length: Option<f64>,
    pub max_length: Option<f64>,
    pub has_clip: Option<bool>,
    pub in_progress: Option<bool>,
    pub q: Option<String>,
    pub recognized_license_plates: Vec<String>,
    pub sort: Sort,
    pub limit: u64,
    pub offset: u64,
}

impl Default for Filters {
    fn default() -> Self {
        Self {
            cameras: Vec::new(),
            labels: Vec::new(),
            sub_labels: Vec::new(),
            zones: Vec::new(),
            after: None,
            before: None,
            min_score: None,
            max_score: None,
            min_length: None,
            max_length: None,
            has_clip: None,
            in_progress: None,
            q: None,
            recognized_license_plates: Vec::new(),
            sort: Sort::default(),
            limit: DEFAULT_LIMIT,
            offset: 0,
        }
    }
}

/// The active server a filtered feed reads from, plus the cheap change marker the API hashes into
/// its `ETag` and the count it reports as `total`.
#[derive(Debug, Clone, PartialEq)]
pub struct FeedState {
    /// `None` when no Frigate server is configured yet, so the feed is empty rather than broken.
    pub server_id: Option<u64>,
    pub total: i64,
    pub latest_update: Option<Timestamp>,
}

/// One page of the feed. `next_offset` is `None` on the last page.
#[derive(Debug)]
pub struct Feed {
    pub items: Vec<Event>,
    pub next_offset: Option<u64>,
}

/// Count and newest `updated_at` for the filtered rows, read before the page itself so a matching
/// `If-None-Match` skips the page query entirely.
///
/// With `q` set, a full-text miss is retried with trigrams (see [`Search`]); the aggregate must
/// describe the pass the page will read, or the `ETag` would say "empty" for a page that isn't.
pub async fn feed_state(filters: &Filters) -> laravel::Result<FeedState> {
    let Some(server_id) = active_server_id().await? else {
        return Ok(FeedState {
            server_id: None,
            total: 0,
            latest_update: None,
        });
    };

    let state = state_of(filters, server_id, Search::FullText).await?;
    let state = if state.total == 0 && filters.q.is_some() {
        state_of(filters, server_id, Search::Trigram).await?
    } else {
        state
    };

    Ok(FeedState {
        server_id: Some(server_id),
        total: state.total,
        latest_update: state.latest_update,
    })
}

async fn state_of(filters: &Filters, server_id: u64, search: Search) -> laravel::Result<StateRow> {
    Ok(filtered(db::table("events"), server_id, filters, search)
        .select((
            col("*").count().alias("total"),
            col("updated_at").max().alias("latest_update"),
        ))
        .first::<StateRow>()
        .await?
        .unwrap_or(StateRow {
            total: 0,
            latest_update: None,
        }))
}

/// One page of the feed. Reads one row past `limit` so the caller knows whether another page
/// follows without an extra count.
pub async fn feed(filters: &Filters, server_id: Option<u64>) -> laravel::Result<Feed> {
    let Some(server_id) = server_id else {
        return Ok(Feed {
            items: Vec::new(),
            next_offset: None,
        });
    };

    let mut items = page(filters, server_id, Search::FullText).await?;
    if items.is_empty() && filters.q.is_some() {
        items = page(filters, server_id, Search::Trigram).await?;
    }

    let has_more = items.len() as u64 > filters.limit;
    items.truncate(filters.limit as usize);

    Ok(Feed {
        items,
        next_offset: has_more.then(|| filters.offset + filters.limit),
    })
}

async fn page(filters: &Filters, server_id: u64, search: Search) -> laravel::Result<Vec<Event>> {
    feed_query_with(filters, server_id, search)
        .limit(filters.limit.saturating_add(1))
        .offset(filters.offset)
        .get()
        .await
}

/// The page query with the filters applied and the sort order in place, without limit or offset.
pub fn feed_query(filters: &Filters, server_id: u64) -> db::Builder<Event> {
    feed_query_with(filters, server_id, Search::FullText)
}

/// The same query as [`feed_query`] with an explicit `q` strategy, so the trigram rescue pass can
/// be planned and inspected like the default one.
pub fn feed_query_with(filters: &Filters, server_id: u64, search: Search) -> db::Builder<Event> {
    ordered(filtered(Event::query(), server_id, filters, search), filters.sort)
}

/// The row shape of a timeline marker: the local event projection the scrubber draws.
#[derive(Debug, Clone, PartialEq, Serialize, db::FromRow)]
pub struct Marker {
    pub id: String,
    pub start_time: f64,
    pub end_time: Option<f64>,
    pub label: String,
}

/// Events overlapping the interval, for the timeline scrubber. Markers are read from the local
/// read model, never from Frigate, so a slow or unreachable NVR only affects the video itself.
pub async fn markers(camera: &str, from: f64, to: f64) -> laravel::Result<Vec<Marker>> {
    db::table("events")
        .select((col("id"), col("start_time"), col("end_time"), col("label")))
        .filter(col("camera").eq(camera))
        .filter(col("start_time").lt(to))
        .filter(db::any([col("end_time").gt(from), col("end_time").is_null()]))
        .order_by(col("start_time").asc())
        .order_by(col("id").asc())
        .limit(5_000)
        .get()
        .await
}

/// Insert new events and refresh the ones that already exist, in one
/// `INSERT ... ON CONFLICT (id) DO UPDATE` statement.
///
/// Unmatched Frigate fields survive in `data`, because it is stored as the serialized event blob.
pub async fn upsert(server_id: u64, events: &[FrigateEvent]) -> laravel::Result<u64> {
    let now = laravel::now().timestamp();

    let rows: Vec<_> = events
        .iter()
        .map(|event| {
            values! {
                id: event.id.clone(),
                server_id: server_id,
                camera: event.camera.clone(),
                label: event.label.clone(),
                sub_label: event.sub_label.clone(),
                zones: json!(event.zones),
                start_time: event.start_time,
                end_time: event.end_time,
                top_score: event.top_score,
                false_positive: event.false_positive.unwrap_or(false),
                has_clip: event.has_clip,
                has_snapshot: event.has_snapshot,
                plus_id: event.plus_id.clone(),
                "box": event.bounding_box.as_ref().map(|bounding_box| json!(bounding_box)),
                data: data_blob(event),
                created_at: now,
                updated_at: now,
            }
        })
        .collect();

    db::table("events")
        .upsert(
            rows,
            ["id"],
            [
                "server_id",
                "camera",
                "label",
                "sub_label",
                "zones",
                "start_time",
                "end_time",
                "top_score",
                "false_positive",
                "has_clip",
                "has_snapshot",
                "plus_id",
                "box",
                "data",
                "updated_at",
            ],
        )
        .await
}

/// Which of these ids are already cached, so a sync can tell a new event from a re-read one.
pub async fn existing_ids(ids: &[String]) -> laravel::Result<Vec<String>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }

    db::table("events")
        .filter(col("id").is_in(ids.to_vec()))
        .pluck("id")
        .await
}

fn data_blob(event: &FrigateEvent) -> Value {
    event.data.as_ref().map(|data| json!(data)).unwrap_or_else(|| json!({}))
}

/// The server the feed reads from. v1 keeps a single active server; the first active one wins.
async fn active_server_id() -> laravel::Result<Option<u64>> {
    db::table("frigate_servers")
        .filter(col("is_active").eq(true))
        .order_by(col("id").asc())
        .value("id")
        .await
}

/// Each filter only adds a predicate when it is set, so PostgreSQL sees the common combinations as
/// simple index scans on `(server_id, camera, start_time)` or `(server_id, label, start_time)`.
fn filtered<M>(query: db::Builder<M>, server_id: u64, filters: &Filters, search: Search) -> db::Builder<M> {
    query
        .filter(col("server_id").eq(server_id))
        .when(!filters.cameras.is_empty(), |query| {
            query.filter(col("camera").is_in(&filters.cameras))
        })
        .when(!filters.labels.is_empty(), |query| {
            query.filter(col("label").is_in(&filters.labels))
        })
        .when(!filters.sub_labels.is_empty(), |query| {
            query.filter(col("sub_label").is_in(&filters.sub_labels))
        })
        .when(!filters.zones.is_empty(), |query| {
            query.filter(zones_match(&filters.zones))
        })
        .when(!filters.recognized_license_plates.is_empty(), |query| {
            query.filter(plates_match(&filters.recognized_license_plates))
        })
        .when_some(filters.after, |query, after| query.filter(col("start_time").gt(after)))
        .when_some(filters.before, |query, before| {
            query.filter(col("start_time").lt(before))
        })
        .when_some(filters.min_score, |query, min| query.filter(col("top_score").ge(min)))
        .when_some(filters.max_score, |query, max| query.filter(col("top_score").le(max)))
        .when_some(filters.min_length, |query, min| {
            query.filter((col("end_time") - col("start_time")).ge(min))
        })
        .when_some(filters.max_length, |query, max| {
            query.filter((col("end_time") - col("start_time")).le(max))
        })
        .when_some(filters.has_clip, |query, has_clip| {
            query.filter(col("has_clip").eq(has_clip))
        })
        .when_some(filters.in_progress, |query, in_progress| {
            query.filter(if in_progress {
                col("end_time").is_null()
            } else {
                col("end_time").is_not_null()
            })
        })
        .when_some(filters.q.as_deref(), |query, term| {
            query.filter(search_match(term, search))
        })
}

/// `search` and `search_text` are generated from the same unaccented, lower-cased string, so both
/// passes read the same text. `simple` only tokenizes and lower-cases; `unaccent` is what folds
/// `cafea` onto `café`. The trigram rescue compares the query with the best matching word inside
/// the text (`word_similarity`, through `%>`); a plain `similarity()` against the whole text would
/// miss a word embedded in a sentence and would not keep `gin_trgm_ops` usable.
fn search_match(term: &str, search: Search) -> db::Condition {
    match search {
        Search::FullText => db::Condition::from(db::raw!(
            "search @@ websearch_to_tsquery('simple', frigate_unaccent({term}))"
        )),
        Search::Trigram => db::Condition::from(db::raw!("search_text %> lower(frigate_unaccent({term}))")),
    }
}

/// Any of the zones matches. One `@>` per zone joined with `OR` is the array "contains any"
/// semantics; `?`/`?|` would say it directly but `jsonb_path_ops` does not index existence
/// operators, so the zone filter would become a sequential scan.
fn zones_match(zones: &[String]) -> db::Condition {
    db::any(
        zones
            .iter()
            .map(|zone| db::raw!("zones @> jsonb_build_array({zone}::text)")),
    )
}

/// Any of the plate values matches. A value Frigate would read as a regular expression (it starts
/// with `^` or contains `.[]?+*`) runs as one; every other value is an exact plate.
///
/// The key check is redundant next to the equality but lets the planner prove the partial index's
/// predicate; it cannot derive `data ? 'recognized_license_plate'` from `->>` alone.
fn plates_match(plates: &[String]) -> db::Condition {
    let has_plate = || db::raw!(db::AssertSqlSafe("data ? 'recognized_license_plate'"));

    db::any(plates.iter().map(|plate| {
        if plate_pattern(plate) {
            db::Condition::from(db::raw!("data->>'recognized_license_plate' ~ {plate}"))
        } else {
            has_plate() & db::raw!("data->>'recognized_license_plate' = {plate}")
        }
    }))
}

fn plate_pattern(plate: &str) -> bool {
    plate.starts_with('^') || plate.chars().any(|c| matches!(c, '.' | '[' | ']' | '?' | '+' | '*'))
}

/// Score orders put rows without a score last; the primary key breaks every remaining tie.
fn ordered<M>(query: db::Builder<M>, sort: Sort) -> db::Builder<M> {
    match sort {
        Sort::DateAsc => query.order_by(col("start_time").asc()).order_by(col("id").asc()),
        Sort::DateDesc => query.order_by(col("start_time").desc()).order_by(col("id").desc()),
        Sort::ScoreAsc => query
            .order_by(db::raw!("(top_score is null)").asc())
            .order_by(col("top_score").asc())
            .order_by(col("id").asc()),
        Sort::ScoreDesc => query
            .order_by(db::raw!("(top_score is null)").asc())
            .order_by(col("top_score").desc())
            .order_by(col("id").desc()),
    }
}

/// The row shape of the state marker query.
#[derive(db::FromRow)]
struct StateRow {
    total: i64,
    latest_update: Option<Timestamp>,
}
