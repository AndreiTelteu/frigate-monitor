use laravel::model::model;
use laravel::time::Timestamp;

#[model]
pub struct FrigateServer {
    pub id: u64,
    pub name: String,
    pub base_url: String,
    pub username: Option<String>,
    pub password_enc: Option<Vec<u8>>,
    #[default]
    pub verify_tls: bool,
    pub frigate_version: Option<String>,
    #[default]
    pub is_active: bool,
    pub last_synced_at: Option<Timestamp>,
    pub last_error: Option<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}
