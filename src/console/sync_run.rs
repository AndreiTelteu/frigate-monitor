use laravel::console::{Console, command};
use laravel::task;
use laravel::time::ToSpan;

use crate::sync::worker::{self, Options};

/// Run the Frigate sync loop: config every 60 s, events every 15 s, reconcile hourly.
#[command("sync:run", long_running)]
pub async fn run(
    /// Run a single cycle and exit instead of looping.
    #[arg(long)]
    once: bool,
    /// Days of history the first backfill of a camera covers.
    #[arg(long, value_name = "DAYS")]
    days: Option<f64>,
    console: &mut Console,
) -> laravel::Result<u8> {
    let mut options = Options::default();

    if let Some(days) = days {
        options.bootstrap_days = days;
    }

    if once {
        worker::run_cycle_with(&options).await?;
        console.success("Ran one sync cycle.");

        return Ok(0);
    }

    let shutdown = console.trap_shutdown()?;

    console.info(format!(
        "Syncing Frigate every {} seconds. Press Ctrl+C to stop.",
        worker::CYCLE_INTERVAL_SECONDS
    ));

    loop {
        worker::run_cycle_with(&options).await?;

        task::select! {
            _ = task::sleep(worker::CYCLE_INTERVAL_SECONDS.seconds()) => {}
            _ = shutdown.wait() => {
                console.info("Stopped.");

                return Ok(130);
            }
        }
    }
}
