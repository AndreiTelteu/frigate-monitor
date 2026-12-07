use laravel::model::model;
use laravel::time::Timestamp;

#[model]
pub struct SavedView {
    pub id: u64,
    pub user_id: u64,
    pub name: String,
    #[default]
    pub filters: serde_json::Value,
    pub created_at: Timestamp,
}
