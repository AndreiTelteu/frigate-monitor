use laravel::Error;
use laravel::model::{model, update};
use laravel::time::Timestamp;

use crate::auth::{decrypt, encrypt};

#[model]
pub struct FrigateServer {
    pub id: u64,
    pub name: String,
    pub base_url: String,
    pub username: Option<String>,
    /// AES-256-GCM ciphertext of the Frigate password; never serialized or logged.
    #[serde(skip)]
    pub password_enc: Option<Vec<u8>>,
    #[default]
    pub verify_tls: bool,
    pub frigate_version: Option<String>,
    #[default]
    pub is_active: bool,
    pub last_synced_at: Option<Timestamp>,
    pub last_error: Option<String>,
    /// Nullable on purpose: the worker adopts `FRIGATE_URL` with a raw table insert, which does not
    /// set timestamps. A non-optional field would make every server read fail on that row.
    pub created_at: Option<Timestamp>,
    pub updated_at: Option<Timestamp>,
}

/// The Frigate login the application keeps for `POST /api/login`.
pub struct FrigateCredentials {
    pub username: String,
    pub password: String,
}

impl FrigateServer {
    /// The single-household v1 server: the first active row.
    pub async fn active() -> laravel::Result<Option<Self>> {
        Self::query().filter(Self::is_active.eq(true)).first().await
    }

    pub fn has_credentials(&self) -> bool {
        self.username
            .as_deref()
            .is_some_and(|username| !username.trim().is_empty())
            && self.password_enc.is_some()
    }

    /// The stored credentials, or `None` when they're absent or the ciphertext can't be read.
    pub fn credentials(&self) -> Option<FrigateCredentials> {
        let username = self.username.as_deref()?.trim();

        if username.is_empty() {
            return None;
        }

        let encrypted = self.password_enc.as_deref()?;

        match decrypt(encrypted) {
            Ok(password) => Some(FrigateCredentials {
                username: username.to_owned(),
                password,
            }),
            Err(error) => {
                tracing::warn!(
                    server_id = self.id,
                    %error,
                    "the stored Frigate credentials couldn't be decrypted"
                );

                None
            }
        }
    }

    /// Encrypt and store the Frigate credentials. The plain password only exists in memory here.
    pub async fn save_credentials(&mut self, username: &str, password: &str) -> laravel::Result<()> {
        let username = username.trim();

        if username.is_empty() {
            return Err(Error::msg("the Frigate username must not be empty"));
        }

        if password.is_empty() {
            return Err(Error::msg("the Frigate password must not be empty"));
        }

        let encrypted = encrypt(password)?;

        update!(self {
            username: username,
            password_enc: encrypted,
        })
        .await?;

        Ok(())
    }
}
