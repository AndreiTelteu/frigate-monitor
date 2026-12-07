use laravel::model::model;
use laravel::time::Timestamp;

#[model]
pub struct Camera {
    pub id: u64,
    pub server_id: u64,
    pub name: String,
    pub friendly_name: Option<String>,
    #[default]
    pub enabled: bool,
    pub width: Option<i32>,
    pub height: Option<i32>,
    #[default]
    pub zones: serde_json::Value,
    #[default]
    pub labels: serde_json::Value,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}
