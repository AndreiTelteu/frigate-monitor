use app::models::User;
use laravel::testing::prelude::*;

#[laravel::test]
async fn the_api_reports_laravels_version(app: Application) {
    let user = User::factory().create().await.expect("a test user");
    app.get("/api/version")
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json(json!({ "laravel": laravel::VERSION }));
}
