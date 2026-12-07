//! Logging defaults for this deployment.
//!
//! The framework already reads `LOG_LEVEL` (or `RUST_LOG`, which wins) and `LOG_FORMAT`. Only the
//! format needs a default here: the app ships to a server whose logs are collected line by line,
//! so JSON is the default unless `LOG_FORMAT` says otherwise. Level, channels and per-channel
//! levels stay exactly as the environment configures them.

use laravel::config::logging::{LogFormat, Logging};
use laravel::config::{self, Env};

#[config::section]
fn logging(env: &Env) -> Logging {
    let mut logging = Logging::from_env(env);

    if env.get::<String>("LOG_FORMAT").is_none() {
        logging.format = LogFormat::Json;
    }

    logging
}
