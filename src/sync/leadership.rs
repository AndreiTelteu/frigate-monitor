//! One writer per server, enforced with a PostgreSQL advisory lock.
//!
//! `pg_try_advisory_lock` is a *session* lock: it belongs to the connection that took it, so the
//! cycle needs a connection it holds for its whole duration. That connection is deliberately
//! **not** one from the framework pool:
//!
//! * the cycle's own queries need pooled connections, and a pool of one would deadlock against
//!   the lock holder (the framework's test pool is exactly one);
//! * a connection returned to the pool with a lock still held would be unlocked by whichever
//!   session picked it up next, or never.
//!
//! So [`acquire`] opens a private connection from the application's database configuration,
//! takes the lock on it and hands it back to [`Leadership`]. Dropping the connection ends the
//! session, which releases the lock — a panic therefore cannot leave the worker locked out.
//!
//! The key hashes the server id **and the application's database name**. Advisory locks are
//! cluster-wide, so without the database name a staging copy of this app on the same PostgreSQL
//! cluster would block production's sync, and parallel tests (one database each) would block each
//! other.
//!
//! Redis is not consulted. Leadership must be correct when Redis is down, and a dependency that
//! can only be skipped is worse than one that is absent: the worker's availability is exactly the
//! availability of Frigate and PostgreSQL.

use laravel::config::database::Source;
use laravel::db::sqlx::postgres::PgConnectOptions;
use laravel::db::sqlx::{Connection as _, PgConnection};
use laravel::db::{self, sqlx};

use crate::sync::Error;

/// A held advisory lock, released when this value is dropped.
#[derive(Debug)]
pub struct Leadership {
    connection: PgConnection,
    key: i64,
}

/// Try to become the writer for `server_id`.
///
/// `Ok(None)` means another worker holds the lock, which is not an error: the cycle is skipped.
pub async fn acquire(server_id: u64) -> laravel::Result<Option<Leadership>> {
    let key = lock_key(server_id, &application_database().await?);
    let options = connect_options()?;

    let mut connection = PgConnection::connect_with(&options).await?;

    let acquired: bool = sqlx::query_scalar("SELECT pg_try_advisory_lock($1)")
        .bind(key)
        .fetch_one(&mut connection)
        .await?;

    if !acquired {
        return Ok(None);
    }

    Ok(Some(Leadership { connection, key }))
}

impl Leadership {
    pub fn key(&self) -> i64 {
        self.key
    }

    /// Unlock explicitly so the next cycle can start before this connection is torn down.
    pub async fn release(mut self) -> laravel::Result<()> {
        let released: bool = sqlx::query_scalar("SELECT pg_advisory_unlock($1)")
            .bind(self.key)
            .fetch_one(&mut self.connection)
            .await?;

        if !released {
            tracing::warn!(
                key = self.key,
                "the sync advisory lock was already released; another cycle may have run"
            );
        }

        Ok(())
    }
}

/// The database this application is talking to, which namespaces the lock.
async fn application_database() -> laravel::Result<String> {
    Ok(db::query!("SELECT current_database()")
        .scalar::<String>()
        .await?
        .unwrap_or_default())
}

/// Connect options for the default connection, so the lock session talks to the same server as
/// the queries it guards.
fn connect_options() -> std::result::Result<PgConnectOptions, Error> {
    let database = &laravel::config().database;

    let connection = database
        .connections
        .get(&database.default)
        .ok_or_else(|| Error::Data(format!("no `{}` database connection", database.default)))?;

    match &connection.source {
        Source::Url(url) => url
            .parse::<PgConnectOptions>()
            .map_err(|error| Error::Data(format!("the database URL is not a PostgreSQL URL: {error}"))),
        Source::Postgres(options) => Ok(options.clone()),
        other => Err(Error::Data(format!(
            "the database connection `{}` is not PostgreSQL ({other:?})",
            database.default
        ))),
    }
}

/// A stable 64-bit key for `(database, server_id)`.
///
/// FNV-1a over the database name and the server id's little-endian bytes, then a 64-bit finaliser
/// so the low bits PostgreSQL stores spread across the whole key space.
pub fn lock_key(server_id: u64, database: &str) -> i64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;

    for byte in database.as_bytes().iter().copied().chain(server_id.to_le_bytes()) {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }

    hash ^= hash >> 33;
    hash = hash.wrapping_mul(0xff51_afd7_ed55_8ccd);
    hash ^= hash >> 33;

    hash as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_stable_and_distinct() {
        let key = lock_key(1, "frigate_monitor");

        assert_eq!(key, lock_key(1, "frigate_monitor"));
        assert_ne!(key, lock_key(2, "frigate_monitor"));
        assert_ne!(key, lock_key(1, "frigate_monitor_2"));
    }
}
