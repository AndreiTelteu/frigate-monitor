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
//! So [`acquire`] opens an unregistered on-demand connection from the application's database
//! configuration, holds it open with a transaction, takes the lock on it and hands it back to
//! [`Leadership`]. Dropping the transaction rolls back and closes the connection, which ends the
//! session and releases the lock — a panic therefore cannot leave the worker locked out.
//!
//! The key hashes the server id **and the application's database name**. Advisory locks are
//! cluster-wide, so without the database name a staging copy of this app on the same PostgreSQL
//! cluster would block production's sync, and parallel tests (one database each) would block each
//! other.
//!
//! Redis is not consulted. Leadership must be correct when Redis is down, and a dependency that
//! can only be skipped is worse than one that is absent: the worker's availability is exactly the
//! availability of Frigate and PostgreSQL.

use laravel::config::database::{ConnectionConfig, Source};
use laravel::db::{self, Transaction};

use crate::sync::Error;

/// A held advisory lock, released when this value is dropped.
#[derive(Debug)]
pub struct Leadership {
    transaction: Transaction<'static>,
    key: i64,
}

/// Try to become the writer for `server_id`.
///
/// `Ok(None)` means another worker holds the lock, which is not an error: the cycle is skipped.
pub async fn acquire(server_id: u64) -> laravel::Result<Option<Leadership>> {
    let key = lock_key(server_id, &application_database().await?);
    let connection = db::manager().connect(connection_config()?)?;
    let mut transaction = connection.begin().await?;

    let acquired: bool = transaction
        .query("SELECT pg_try_advisory_lock($1)")
        .bind(key)
        .scalar()
        .await?
        .unwrap_or(false);

    if !acquired {
        return Ok(None);
    }

    Ok(Some(Leadership { transaction, key }))
}

impl Leadership {
    pub fn key(&self) -> i64 {
        self.key
    }

    /// Unlock explicitly so the next cycle can start before this connection is torn down.
    pub async fn release(mut self) -> laravel::Result<()> {
        let released: bool = self
            .transaction
            .query("SELECT pg_advisory_unlock($1)")
            .bind(self.key)
            .scalar()
            .await?
            .unwrap_or(false);

        if !released {
            tracing::warn!(
                key = self.key,
                "the sync advisory lock was already released; another cycle may have run"
            );
        }

        self.transaction.commit().await?;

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

/// Connection options for the default connection, so the lock session talks to the same server as
/// the queries it guards. The pool is capped at one connection because this handle only ever holds
/// the lock session.
fn connection_config() -> std::result::Result<ConnectionConfig, Error> {
    let database = &laravel::config().database;

    let connection = database
        .connections
        .get(&database.default)
        .ok_or_else(|| Error::Data(format!("no `{}` database connection", database.default)))?;

    if !matches!(&connection.source, Source::Url(_) | Source::Postgres(_)) {
        return Err(Error::Data(format!(
            "the database connection `{}` is not PostgreSQL",
            database.default
        )));
    }

    let mut config = connection.clone();
    config.max_connections = 1;

    Ok(config)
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
