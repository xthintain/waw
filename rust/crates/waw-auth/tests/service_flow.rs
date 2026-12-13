//! Service-level register/login parity with the Node `AuthService` tests.

mod support;

use std::sync::Arc;

use support::{service_with, test_config, FixedClock, MemoryStore, NODE_HASH_PASSWORD1, PASSWORD};
use waw_auth::error::AuthErrorCode;

fn service(store: Arc<MemoryStore>) -> waw_auth::service::AuthService {
    service_with(test_config(), store, Arc::new(FixedClock(1_700_000_000)))
}

#[tokio::test]
async fn register_normalizes_email_and_persists_a_local_account() {
    let store = MemoryStore::new();
    let service = service(store.clone());
    let result = service
        .register("Alice@Example.COM", PASSWORD)
        .await
        .expect("register");

    assert_eq!(result.email, "alice@example.com");
    assert_eq!(result.user_id, "u1");
    assert!(!result.access_token.is_empty());
    assert!(!result.refresh_token.is_empty());
    assert_ne!(result.access_token, result.refresh_token);
    assert_eq!(result.access_token.split('.').count(), 3);
    assert_eq!(result.refresh_token.split('.').count(), 3);

    let record = store
        .find_by_email_sync("alice@example.com")
        .expect("record");
    assert_eq!(record.provider.as_deref(), Some("local"));
    assert_eq!(record.provider_id, None);
    assert!(record
        .password_hash
        .as_deref()
        .is_some_and(|hash| hash.starts_with("$2b$10$")));
    assert!(record.refresh_token_hash.is_some());
    assert_eq!(store.count(), 1);
}

#[tokio::test]
async fn weak_password_uses_node_policy_messages() {
    let service = service(MemoryStore::new());
    let error = service
        .register("a@b.co", "short")
        .await
        .expect_err("too short");
    assert_eq!(error.code, AuthErrorCode::WeakPassword);
    assert_eq!(error.message, "密码至少 8 位");

    let error = service
        .register("a@b.co", "12345678")
        .await
        .expect_err("no letter");
    assert_eq!(error.message, "密码需包含字母");

    let error = service
        .register("a@b.co", "abcdefgh")
        .await
        .expect_err("no digit");
    assert_eq!(error.message, "密码需包含数字");
}

#[tokio::test]
async fn duplicate_registration_returns_user_exists() {
    let service = service(MemoryStore::new());
    service
        .register("dup@example.com", PASSWORD)
        .await
        .expect("first");
    let error = service
        .register("DUP@example.com", PASSWORD)
        .await
        .expect_err("duplicate");
    assert_eq!(error.code, AuthErrorCode::UserExists);
    assert_eq!(error.message, "该邮箱已注册");
}

#[tokio::test]
async fn invalid_email_is_invalid_credentials() {
    let service = service(MemoryStore::new());
    for email in ["not-an-email", "a@b", "a@.co"] {
        let error = service
            .register(email, PASSWORD)
            .await
            .expect_err("invalid email");
        assert_eq!(error.code, AuthErrorCode::InvalidCredentials);
        assert_eq!(error.message, "邮箱格式不正确");
    }
}

#[tokio::test]
async fn login_is_case_insensitive_and_uniform_on_failure() {
    let store = MemoryStore::new();
    store.insert("bob@example.com", Some(NODE_HASH_PASSWORD1), None);
    let service = service(store);

    let result = service
        .local_login("BOB@Example.com", PASSWORD)
        .await
        .expect("login");
    assert_eq!(result.email, "bob@example.com");

    let error = service
        .local_login("bob@example.com", "wrong-password")
        .await
        .expect_err("wrong password");
    assert_eq!(error.code, AuthErrorCode::InvalidCredentials);
    assert_eq!(error.message, "邮箱或密码错误");

    // Unknown accounts get the identical error (no account enumeration).
    let error = service
        .local_login("ghost@example.com", PASSWORD)
        .await
        .expect_err("unknown user");
    assert_eq!(error.code, AuthErrorCode::InvalidCredentials);
    assert_eq!(error.message, "邮箱或密码错误");
}

#[tokio::test]
async fn oauth_users_without_a_password_cannot_log_in() {
    let store = MemoryStore::new();
    store.insert("oauth@example.com", None, None);
    let service = service(store);
    let error = service
        .local_login("oauth@example.com", PASSWORD)
        .await
        .expect_err("no local password");
    assert_eq!(error.code, AuthErrorCode::InvalidCredentials);
}

#[tokio::test]
async fn access_verification_returns_the_identity() {
    let service = service(MemoryStore::new());
    let result = service
        .register("verify@example.com", PASSWORD)
        .await
        .expect("register");
    let identity = service
        .verify_access(&result.access_token)
        .expect("verify access");
    assert_eq!(identity.sub, result.user_id);
    assert_eq!(identity.email, "verify@example.com");
}

#[tokio::test]
async fn oauth_stub_messages_match_node() {
    let unconfigured = service(MemoryStore::new());
    let error = unconfigured
        .oauth_login("google")
        .expect_err("unconfigured");
    assert_eq!(error.code, AuthErrorCode::OauthUnconfigured);
    assert_eq!(
        error.message,
        "OAuth provider \"google\" 未配置（在 .env 填写 OAUTH_GOOGLE_CLIENT_ID/SECRET 后接入）"
    );

    let configured = service_with(
        support::config_with_oauth(&["github"]),
        MemoryStore::new(),
        Arc::new(FixedClock(1_700_000_000)),
    );
    let error = configured.oauth_login("github").expect_err("stub");
    assert_eq!(error.code, AuthErrorCode::OauthUnconfigured);
    assert_eq!(
        error.message,
        "OAuth github 策略待接入（passport-oauth2 流程）"
    );

    // Case-sensitive provider matching, like `Array.includes`.
    let error = configured.oauth_login("GitHub").expect_err("case");
    assert!(error.message.contains("\"GitHub\" 未配置"));
}
