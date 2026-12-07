use laravel::db::AnyTransaction;

/// The text the feed searches: label, sub-label, description and plate, case-folded and stripped of
/// diacritics. `search` (the `tsvector`) and `search_text` (the trigram source) are both generated
/// from exactly this string, so the two indexes can never drift apart.
///
/// `unaccent` is STABLE because it resolves its dictionary through `search_path`; a generated
/// column needs an IMMUTABLE expression, so the fixed-dictionary call is wrapped in a function that
/// pins that lookup once.
const SEARCH_TEXT: &str = "lower(frigate_unaccent(\
    coalesce(label, '') || ' ' || coalesce(sub_label, '') || ' ' || \
    coalesce(data->>'description', '') || ' ' || \
    coalesce(data->>'recognized_license_plate', '')))";

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    for statement in [
        "CREATE EXTENSION IF NOT EXISTS pg_trgm",
        "CREATE EXTENSION IF NOT EXISTS unaccent",
        "CREATE OR REPLACE FUNCTION frigate_unaccent(text) RETURNS text \
         LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT \
         AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$",
    ] {
        tx.query(statement).statement().await?;
    }

    // One rewrite rebuilds both generated columns: `search_text` feeds the trigram index and
    // `search` keeps the full-text index, now over the diacritic-free text.
    for statement in [
        format!(
            "ALTER TABLE events \
             DROP COLUMN search, \
             ADD COLUMN search_text text GENERATED ALWAYS AS ({SEARCH_TEXT}) STORED, \
             ADD COLUMN search tsvector GENERATED ALWAYS AS \
             (to_tsvector('simple', {SEARCH_TEXT})) STORED"
        ),
        "CREATE INDEX events_search_gin ON events USING gin (search)".to_owned(),
        "CREATE INDEX events_search_text_trgm_gin ON events USING gin (search_text gin_trgm_ops)"
            .to_owned(),
    ] {
        tx.query(laravel::db::sqlx::AssertSqlSafe(statement))
            .statement()
            .await?;
    }

    Ok(())
}
