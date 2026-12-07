use laravel::console::{Console, command};
use laravel::db;

use crate::models::sync_cursor;
use crate::sync::{backfill, catalogue, state, store, worker};

/// Rebuild the local event cache from Frigate.
///
/// Deletes, for every active server:
///
/// * every row of `events` for that server — which cascades to `event_notes`, because the notes
///   reference the event; notes are user data Frigate cannot restore, so `--force` is required
///   when any exist;
/// * every row of `sync_cursors` for that server, so each camera bootstraps again;
///
/// then downloads `--days` of history per camera and rewrites the cursors. Nothing else is
/// touched: tags, saved views, settings and the `cameras` table survive.
#[command("sync:rebuild")]
pub async fn rebuild(
    /// Days of history to download back.
    #[arg(long, default_value_t = 30.0)]
    days: f64,
    /// Delete local notes along with their events; they cannot be recovered from Frigate.
    #[arg(long)]
    force: bool,
    console: &mut Console,
) -> laravel::Result<u8> {
    let servers = worker::sync_targets().await?;

    if servers.is_empty() {
        console.warn("No active Frigate server is configured.");

        return Ok(1);
    }

    let now = worker::now_seconds();
    let after = now as f64 - days * 86_400.0;
    let mut failures = 0;

    for server in servers {
        let server_id = server.id;
        let events: i64 = db::query!("SELECT count(*) FROM events WHERE server_id = {server_id}")
            .scalar()
            .await?
            .unwrap_or(0);
        let notes: i64 = db::query!("SELECT count(*) FROM event_notes WHERE server_id = {server_id}")
            .scalar()
            .await?
            .unwrap_or(0);

        console.info(format!(
            "Server `{}`: dropping {events} events and {notes} event notes, then downloading {days} days.",
            server.name
        ));

        if notes > 0 && !force {
            console.error(format!(
                "{notes} event notes would be deleted with their events and cannot be recovered from Frigate. Re-run with --force to discard them."
            ));

            return Ok(1);
        }

        let client = worker::client_for(&server)?;

        store::purge(server_id).await?;
        state::Health::shared().forget(server_id);

        let mut cameras = catalogue::enabled_cameras(server_id).await?;

        if cameras.is_empty() {
            catalogue::refresh(&client, server_id).await?;
            cameras = catalogue::enabled_cameras(server_id).await?;
        }

        if cameras.is_empty() {
            console.error("Frigate reports no enabled cameras; nothing to download.");

            return Ok(1);
        }

        let mut written = 0;

        for camera in &cameras {
            match backfill::run(server_id, &client, camera, after, now as f64, backfill::WINDOW_SECONDS).await {
                Ok(report) => {
                    sync_cursor::mark_full_sync(server_id, camera).await?;

                    if let Some(newest) = report.newest {
                        sync_cursor::advance(server_id, camera, newest).await?;
                    }

                    written += report.written;

                    console.info(format!(
                        "  {camera}: {} rows, {} pages, {} newest",
                        report.written,
                        report.pages,
                        report
                            .newest
                            .map_or_else(|| "-".to_owned(), |newest| newest.to_string()),
                    ));
                }
                Err(error) => {
                    failures += 1;
                    console.error(format!("  {camera}: {error}"));
                }
            }
        }

        console.success(format!(
            "Rebuilt `{}`: {written} rows across {} cameras.",
            server.name,
            cameras.len()
        ));
    }

    Ok(if failures == 0 { 0 } else { 1 })
}
