use laravel::model::model;

#[model]
pub struct Setting {
    #[key]
    pub key: String,
    pub value: serde_json::Value,
}
