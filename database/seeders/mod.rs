use laravel::db::seeder;
use laravel::model::create;

use crate::models::User;

/// The first account, created by `db:seed`.
///
/// A deployment must not end up with the `test@example.com` / `password` pair that the
/// scaffold ships for local development, so the values come from the environment when
/// they are set. `ADMIN_EMAIL` and `ADMIN_PASSWORD` are what a real deployment provides;
/// the local defaults only exist so `cargo test` and a fresh checkout keep working.
#[seeder(default, without_events)]
pub async fn database() -> laravel::Result<()> {
    let name = std::env::var("ADMIN_NAME").unwrap_or_else(|_| "Test User".to_owned());
    let email = std::env::var("ADMIN_EMAIL").unwrap_or_else(|_| "test@example.com".to_owned());
    let password = std::env::var("ADMIN_PASSWORD").unwrap_or_else(|_| "password".to_owned());

    create!(User::factory() {
        name: name,
        email: email,
        password: password.as_str(),
    })
    .await?;

    Ok(())
}
