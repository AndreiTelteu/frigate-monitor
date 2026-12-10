mod inspire;
mod push_test;
mod sync_purge;
mod sync_rebuild;
mod sync_run;
mod sync_status;

use laravel::schedule::{self, Schedule};

#[schedule::tasks]
fn schedule(schedule: &mut Schedule) {
    schedule.command("inspire").hourly();
}
