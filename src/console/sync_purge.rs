use laravel::console::{Console, command};
use laravel::db;

use crate::sync::{state, store, worker};

/// Delete the local event cache without rebuilding it.
///
/// Drops every row of `events` and `sync_cursors` for each active server, which also deletes the
/// notes attached to those events (`event_notes.event_id` cascades). Frigate cannot restore a
/// note, so `--force` is required when any exist. The next `sync:run` backfills from scratch.
#[command("sync:purge")]
pub async fn purge(
    /// Delete local notes along with their events; they cannot be recovered from Frigate.
    #[arg(long)]
    force: bool,
    console: &mut Console,
) -> laravel::Result<u8> {
    let servers = worker::active_servers().await?;

    if servers.is_empty() {
        console.warn("No active Frigate server is configured.");

        return Ok(1);
    }

    for server in servers {
        let server_id = server.id;
        let notes: i64 = db::query!("SELECT count(*) FROM event_notes WHERE server_id = {server_id}")
            .scalar()
            .await?
            .unwrap_or(0);

        if notes > 0 && !force {
            console.error(format!(
                "Server `{}` has {notes} event notes; deleting its events would delete them. Re-run with --force to discard them.",
                server.name
            ));

            return Ok(1);
        }

        let deleted = store::purge(server_id).await?;

        state::Health::shared().forget(server_id);

        console.success(format!("Purged {deleted} events from `{}`.", server.name));
    }

    Ok(0)
}
