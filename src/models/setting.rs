use laravel::Error;
use laravel::db::{self, values};
use laravel::model::model;
use serde::Serialize;
use serde::de::DeserializeOwned;

/// How long the local event metadata is kept. Media never lives here: Frigate owns the files.
pub const RETENTION_KEY: &str = "cache.retention_days";

/// IMPLEMENTATION_PLAN §15: 180 days of metadata, no media.
pub const DEFAULT_RETENTION_DAYS: u32 = 180;

/// Below a week the review grid loses the history it exists for, and the next backfill spends the
/// whole budget on it.
pub const MIN_RETENTION_DAYS: u32 = 7;

/// Ten years: an upper limit that rejects a typo instead of accepting any number.
pub const MAX_RETENTION_DAYS: u32 = 3_650;

#[model]
pub struct Setting {
    #[key]
    pub key: String,
    pub value: serde_json::Value,
}

impl Setting {
    /// The stored JSON value, or `None` when it was never written. A malformed value is a missing
    /// setting, not an error: the caller's default is always safe to use.
    pub async fn get<T: DeserializeOwned>(key: &str) -> laravel::Result<Option<T>> {
        let row: Option<Self> = Self::query().filter(Self::key.eq(key)).first().await?;

        Ok(row.and_then(|row| serde_json::from_value(row.value).ok()))
    }

    /// Insert or replace one key. The `settings` table is keyed by `key`, so the upsert is safe to
    /// repeat and never creates duplicates.
    pub async fn put<T: Serialize>(key: &str, value: &T) -> laravel::Result<()> {
        let value = serde_json::to_value(value)
            .map_err(|error| Error::msg(format!("the setting {key} could not be serialized: {error}")))?;

        db::table("settings")
            .upsert(values! { key: key, value: value }, ["key"], ["value"])
            .await?;

        Ok(())
    }

    /// The configured retention in days, clamped to the bounds the settings page offers.
    pub async fn retention_days() -> laravel::Result<u32> {
        let stored = Self::get::<u32>(RETENTION_KEY).await?;

        Ok(clamp_retention(stored.unwrap_or(DEFAULT_RETENTION_DAYS)))
    }
}

/// A stored or submitted retention always lands inside the supported range.
pub fn clamp_retention(days: u32) -> u32 {
    days.clamp(MIN_RETENTION_DAYS, MAX_RETENTION_DAYS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retention_stays_inside_the_offered_range() {
        assert_eq!(clamp_retention(0), MIN_RETENTION_DAYS);
        assert_eq!(clamp_retention(180), 180);
        assert_eq!(clamp_retention(u32::MAX), MAX_RETENTION_DAYS);
    }
}
