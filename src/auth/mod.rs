//! Local session login and the single Frigate JWT cookie.
//!
//! The browser only ever gets the opaque JWT as an HttpOnly `frigate_token` cookie scoped to
//! `/frigate`; the Frigate credentials themselves live encrypted in `frigate_servers` and never
//! leave the server. Everything in this module is framework-agnostic except where it reads the
//! application configuration.

mod credentials;
mod frigate;
mod login_throttle;

/// The cookie nginx forwards to Frigate on `/frigate/*`.
pub const FRIGATE_COOKIE: &str = "frigate_token";

/// One cookie covers `/frigate/api`, `/frigate/vod` and `/frigate/live`.
pub const FRIGATE_COOKIE_PATH: &str = "/frigate";

pub use credentials::{decrypt, encrypt};
pub use frigate::{LoginOutcome, SkipReason, cookie, login};
pub use login_throttle::{allow, forget};
