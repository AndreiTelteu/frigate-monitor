use laravel::model::model;
use laravel::time::Timestamp;

#[model]
pub struct EventNote {
    pub id: u64,
    pub server_id: u64,
    pub event_id: String,
    pub user_id: Option<u64>,
    pub body: String,
    pub created_at: Timestamp,
}
