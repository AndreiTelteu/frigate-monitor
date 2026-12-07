//! AES-256-GCM for the Frigate credentials stored in `frigate_servers.password_enc`.
//!
//! The framework's `Encrypted<T>` model column follows `APP_CIPHER`, which defaults to
//! AES-256-CBC; this PBI asks for AES-GCM specifically, so the credential blob uses its own
//! `Encrypter` with `Cipher::Aes256Gcm` and the same `APP_KEY`. An AES-128 app key still works
//! through the `Aes128Gcm` fallback. A version prefix keeps the stored format recognizable if it
//! ever changes.

use laravel::Error;
use laravel::crypt::{Cipher, Encrypter};

const PREFIX: &[u8] = b"v1:";

fn encrypter() -> laravel::Result<Encrypter> {
    let key = laravel::config()
        .app
        .key
        .clone()
        .ok_or_else(|| Error::msg("APP_KEY is not set, so Frigate credentials can't be encrypted"))?;

    Encrypter::new(&key, Cipher::Aes256Gcm)
        .or_else(|_| Encrypter::new(&key, Cipher::Aes128Gcm))
        .map_err(|error| Error::msg(format!("APP_KEY is not a usable AES-GCM key: {error}")))
}

/// The ciphertext for a credential value, ready for the `bytea` column.
pub fn encrypt(plaintext: &str) -> laravel::Result<Vec<u8>> {
    let payload = encrypter()?
        .encrypt_string(plaintext)
        .map_err(|error| Error::msg(format!("could not encrypt the Frigate credential: {error}")))?;

    let mut stored = PREFIX.to_vec();
    stored.extend_from_slice(payload.as_bytes());

    Ok(stored)
}

/// The plaintext credential value behind a stored blob.
pub fn decrypt(blob: &[u8]) -> laravel::Result<String> {
    let payload = blob
        .strip_prefix(PREFIX)
        .ok_or_else(|| Error::msg("the stored Frigate credential has an unknown format"))?;
    let payload =
        std::str::from_utf8(payload).map_err(|_| Error::msg("the stored Frigate credential isn't valid UTF-8"))?;

    encrypter()?
        .decrypt_string(payload)
        .map_err(|error| Error::msg(format!("could not decrypt the Frigate credential: {error}")))
}
