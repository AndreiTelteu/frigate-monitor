use laravel::console::{Console, command};
use laravel::db;

use crate::sync::{state, worker};

/// Show what the local cache holds and what the sync worker last did.
#[command("sync:status")]
pub async fn status(console: &mut Console) -> laravel::Result<()> {
    let health = state::Health::shared();
    let servers = worker::active_servers().await?;

    if servers.is_empty() {
        console.warn("No active Frigate server is configured.");

        return Ok(());
    }

    for server in servers {
        let server_id = server.id;
        let events: i64 = db::query!("SELECT count(*) FROM events WHERE server_id = {server_id}")
            .scalar()
            .await?
            .unwrap_or(0);
        let distinct: i64 = db::query!("SELECT count(DISTINCT id) FROM events WHERE server_id = {server_id}")
            .scalar()
            .await?
            .unwrap_or(0);
        let open: i64 = db::query!("SELECT count(*) FROM events WHERE server_id = {server_id} AND end_time IS NULL")
            .scalar()
            .await?
            .unwrap_or(0);
        let cameras: i64 = db::query!("SELECT count(*) FROM cameras WHERE server_id = {server_id} AND enabled = true")
            .scalar()
            .await?
            .unwrap_or(0);
        let cursors: i64 = db::query!("SELECT count(*) FROM sync_cursors WHERE server_id = {server_id}")
            .scalar()
            .await?
            .unwrap_or(0);

        console.line(format!("server #{} {}", server.id, server.name));
        console.line(format!(
            "  events: {events} rows, {distinct} distinct ids, {open} still open"
        ));
        console.line(format!("  cameras enabled: {cameras}, cursors: {cursors}"));

        match health.for_server(server.id) {
            Some(sync) => console.line(format!(
                "  last cycle: ok={} rows={} duration={}ms failures={} next={} error={}",
                sync.ok,
                sync.last_rows,
                sync.last_duration_ms,
                sync.consecutive_failures,
                sync.next_attempt_at.map_or_else(|| "-".to_owned(), |at| at.to_string()),
                sync.last_error.unwrap_or_else(|| "-".to_owned()),
            )),
            None => console.line("  last cycle: not run in this process"),
        }
    }

    Ok(())
}
