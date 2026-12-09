//! Session login, logout, and the Frigate cookie refresh hook.
//!
//! Local credentials are checked by the session guard, which also regenerates the session ID and
//! gives the same answer for an unknown email and a wrong password. Only after the local session
//! exists does the handler try Frigate, and a Frigate failure never blocks the local login: with
//! auth off (the LAN fallback) there is simply no cookie to set.

use laravel::auth::Auth;
use laravel::cookie::Cookie;
use laravel::hash::Password;
use laravel::http::IntoResponse;
use laravel::inertia::{self, Page, props};
use laravel::prelude::*;
use laravel::validation::ValidRequest;
use serde_json::json;

use crate::auth::{
    FRIGATE_COOKIE, FRIGATE_COOKIE_PATH, LoginOutcome, allow as allow_login, cookie as frigate_cookie,
    forget as forget_login, login as frigate_login,
};
use crate::models::{FrigateServer, User};

#[laravel::input]
#[validate(anyone)]
pub struct Login {
    #[transform(lowercase)]
    #[validate(required, email)]
    pub email: String,
    #[validate(required)]
    pub password: Password,
}

#[laravel::auth::page(login)]
pub async fn show_login(request: Request) -> Page {
    let csrf_token = request.session().map(|session| session.token()).unwrap_or_default();

    inertia::render(
        "Auth/Login",
        props! {
            csrfToken => csrf_token,
            email => request.old::<String>("email"),
        },
    )
}

pub async fn login(auth: Auth<User>, login: ValidRequest<Login>) -> laravel::Result<Response> {
    let ip = login.request().ip().to_string();

    if !allow_login(&ip).await {
        return Ok(too_many_attempts());
    }

    auth.attempt(&login.email, &login.password).await?;
    forget_login(&ip).await;

    // The next page asks for notification permission once; see `PushPrompt`.
    if let Ok(session) = login.request().session() {
        session.flash("push.ask", true);
    }

    let response = intended(login.request()).into_response();

    Ok(match frigate_login_cookie().await {
        Some(cookie) => response.with_cookie(cookie),
        None => response,
    })
}

pub async fn logout(auth: Auth<User>) -> laravel::Result<Response> {
    auth.logout().await?;

    Ok(Redirect::to("/login")
        .without_cookie(Cookie::new(FRIGATE_COOKIE, "").path(FRIGATE_COOKIE_PATH))
        .into_response())
}

/// The hook a `401` uses: log in to Frigate again and reset the cookie. Auth off is a no-op.
pub async fn refresh() -> laravel::Result<Response> {
    let Some(server) = FrigateServer::active().await? else {
        return Ok(Json(json!({ "refreshed": false })).into_response());
    };

    match frigate_login(&server).await {
        LoginOutcome::Token(token) => Ok(Json(json!({ "refreshed": true }))
            .into_response()
            .with_cookie(frigate_cookie(&token))),
        LoginOutcome::Skipped(_) => Ok(Json(json!({ "refreshed": false })).into_response()),
        LoginOutcome::Rejected => Err(laravel::abort_with(
            502,
            "The NVR rejected the stored Frigate credentials.",
        )),
        LoginOutcome::Unavailable => Err(laravel::abort_with(
            503,
            "The NVR could not be reached to refresh the Frigate session.",
        )),
    }
}

fn intended(request: &Request) -> Redirect {
    let target = request
        .session()
        .ok()
        .and_then(|session| session.pull::<String>("url.intended"));

    Redirect::to(target.unwrap_or_else(|| "/events".to_owned()))
}

fn too_many_attempts() -> Response {
    Response::new("Too many login attempts. Please try again in a minute.")
        .with_status(429)
        .with_header("retry-after", "60")
}

/// Never fatal: the local session is already established, so a missing cookie only means the
/// browser keeps talking to the app, not to Frigate's authenticated proxy.
async fn frigate_login_cookie() -> Option<Cookie> {
    let server = match FrigateServer::active().await {
        Ok(server) => server?,
        Err(error) => {
            tracing::warn!(%error, "could not load the Frigate server for login");

            return None;
        }
    };

    match frigate_login(&server).await {
        LoginOutcome::Token(token) => Some(frigate_cookie(&token)),
        LoginOutcome::Skipped(reason) => {
            tracing::debug!(?reason, "Frigate login skipped");

            None
        }
        LoginOutcome::Rejected => {
            tracing::warn!(server_id = server.id, "Frigate rejected the stored credentials");

            None
        }
        LoginOutcome::Unavailable => {
            tracing::warn!(server_id = server.id, "Frigate could not be reached for login");

            None
        }
    }
}
