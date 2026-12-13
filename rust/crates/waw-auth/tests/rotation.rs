//! Refresh rotation, replay, and token-type isolation.

mod support;

use std::sync::Arc;

use support::{
    service_with, test_config, FixedClock, MemoryStore, NODE_HASH_PASSWORD1, PASSWORD, TEST_SECRET,
};
use waw_auth::error::AuthErrorCode;
use waw_auth::jwt::{JwtCodec, TokenType};
use waw_auth::token_hash::hash_refresh_token;

const T0: i64 = 1_700_000_000;

fn service(store: Arc<MemoryStore>, now: i64) -> waw_auth::service::AuthService {
    service_with(test_config(), store, Arc::new(FixedClock(now)))
}

#[tokio::test]
async fn refresh_rotates_tokens_and_old_refresh_becomes_a_replay() {
    let store = MemoryStore::new();
    let service = service(store.clone(), T0);
    let first = service
        .register("rot@example.com", PASSWORD)
        .await
        .expect("register");

    // The stored digest is SHA-256(refresh token), not bcrypt.
    assert_eq!(
        store.refresh_hash("rot@example.com"),
        Some(hash_refresh_token(&first.refresh_token))
    );

    let second = service.refresh(&first.refresh_token).await.expect("rotate");
    assert_eq!(second.user_id, first.user_id);
    assert_eq!(second.email, first.email);
    assert_ne!(second.access_token, first.access_token);
    assert_ne!(second.refresh_token, first.refresh_token);
    // Rotation persisted the new digest.
    assert_eq!(
        store.refresh_hash("rot@example.com"),
        Some(hash_refresh_token(&second.refresh_token))
    );

    // Replaying the old refresh token fails with Node's message.
    let error = service
        .refresh(&first.refresh_token)
        .await
        .expect_err("old token replay");
    assert_eq!(error.code, AuthErrorCode::BadToken);
    assert_eq!(error.message, "refresh token mismatch");

    // The rotated token still works.
    service
        .refresh(&second.refresh_token)
        .await
        .expect("new token");
}

#[tokio::test]
async fn rejects_refresh_presented_as_access_and_vice_versa() {
    let service = service(MemoryStore::new(), T0);
    let result = service
        .register("mixed@example.com", PASSWORD)
        .await
        .expect("register");

    let error = service
        .verify_access(&result.refresh_token)
        .expect_err("refresh is not access");
    assert_eq!(error.code, AuthErrorCode::BadToken);
    assert_eq!(error.message, "expected access, got refresh");

    let error = service
        .refresh(&result.access_token)
        .await
        .expect_err("access is not refresh");
    assert_eq!(error.code, AuthErrorCode::BadToken);
    assert_eq!(error.message, "expected refresh, got access");
}

#[tokio::test]
async fn expired_refresh_tokens_are_rejected_before_the_hash_check() {
    let store = MemoryStore::new();
    let issued = service(store.clone(), T0)
        .register("exp@example.com", PASSWORD)
        .await
        .expect("register");
    // `exp` is reached at t0 + 7d, so the token is already expired.
    let later = service(store, T0 + 604_800);
    let error = later
        .refresh(&issued.refresh_token)
        .await
        .expect_err("expired");
    assert_eq!(error.code, AuthErrorCode::BadToken);
    assert_eq!(error.message, "token expired");
}

#[tokio::test]
async fn malformed_and_unknown_secret_tokens_are_invalid() {
    let service = service(MemoryStore::new(), T0);
    for token in ["", "not.a.jwt", "a.b.c"] {
        let error = service.refresh(token).await.expect_err("malformed");
        assert_eq!(error.code, AuthErrorCode::BadToken);
        assert_eq!(error.message, "invalid token", "token {token:?}");
    }

    let foreign = JwtCodec::new("another-secret").sign(
        "u1",
        "x@example.com",
        TokenType::Refresh,
        900,
        T0,
        "jti-foreign",
    );
    let error = service.refresh(&foreign).await.expect_err("wrong secret");
    assert_eq!(error.message, "invalid token");
}

#[tokio::test]
async fn unknown_subject_has_no_refresh_session() {
    let service = service(MemoryStore::new(), T0);
    let token = JwtCodec::new(TEST_SECRET).sign(
        "ghost",
        "ghost@example.com",
        TokenType::Refresh,
        900,
        T0,
        "jti-ghost",
    );
    let error = service.refresh(&token).await.expect_err("unknown user");
    assert_eq!(error.code, AuthErrorCode::BadToken);
    assert_eq!(error.message, "refresh session not found");
}

#[tokio::test]
async fn user_without_a_stored_digest_has_no_refresh_session() {
    let store = MemoryStore::new();
    let record = store.insert("nohash@example.com", Some(NODE_HASH_PASSWORD1), None);
    let service = service(store, T0);
    let token = JwtCodec::new(TEST_SECRET).sign(
        &record.id,
        &record.email,
        TokenType::Refresh,
        900,
        T0,
        "jti-nohash",
    );
    let error = service.refresh(&token).await.expect_err("no digest");
    assert_eq!(error.message, "refresh session not found");
}

#[tokio::test]
async fn logout_style_clear_also_revokes_refresh() {
    let store = MemoryStore::new();
    let service = service(store.clone(), T0);
    let result = service
        .register("clear@example.com", PASSWORD)
        .await
        .expect("register");
    // The repository supports `None` to revoke; the HTTP surface does not
    // expose logout yet, but rotation/revocation share the same column.
    use waw_auth::store::UserStore;
    assert!(store
        .update_refresh_token_hash(&result.user_id, None)
        .await
        .expect("clear"));
    let error = service
        .refresh(&result.refresh_token)
        .await
        .expect_err("revoked");
    assert_eq!(error.message, "refresh session not found");
}
