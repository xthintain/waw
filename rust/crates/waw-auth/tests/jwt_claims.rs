//! JWT claim compatibility with Node `jsonwebtoken`.
//!
//! Includes tokens actually signed by the npm `jsonwebtoken@9` package using
//! the same secret the Rust service is configured with, plus service-issued
//! tokens checked for claim order and the `15m` / `7d` TTLs.

mod support;

use std::sync::Arc;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use support::{
    service_with, test_config, FixedClock, MemoryStore, NODE_ACCESS_TOKEN, NODE_JWT_EXP,
    NODE_JWT_IAT, NODE_REFRESH_TOKEN, PASSWORD, TEST_SECRET,
};
use waw_auth::jwt::{parse_ttl_seconds, JwtCodec, JwtVerifyError, TokenType};

fn payload_text(token: &str) -> String {
    let segment = token.split('.').nth(1).expect("payload segment");
    let bytes = URL_SAFE_NO_PAD.decode(segment).expect("base64url");
    String::from_utf8(bytes).expect("utf-8")
}

#[test]
fn verifies_node_signed_access_token() {
    let payload = JwtCodec::new(TEST_SECRET)
        .verify(NODE_ACCESS_TOKEN, TokenType::Access, NODE_JWT_IAT)
        .expect("Node access token must verify");
    assert_eq!(payload.sub, "u-node-1");
    assert_eq!(payload.email, "node@example.com");
    assert_eq!(payload.token_type, TokenType::Access);
    assert_eq!(payload.jti, "jti-node-access");
    assert_eq!(payload.iat, NODE_JWT_IAT);
    assert_eq!(payload.exp, NODE_JWT_EXP);
}

#[test]
fn node_payload_order_matches_the_frozen_claim_layout() {
    // Node's jsonwebtoken emits sub,email,type,jti,iat,exp in exactly this
    // order; the Rust signer reproduces it byte-for-byte.
    assert_eq!(
        payload_text(NODE_ACCESS_TOKEN),
        format!(
            r#"{{"sub":"u-node-1","email":"node@example.com","type":"access","jti":"jti-node-access","iat":{NODE_JWT_IAT},"exp":{NODE_JWT_EXP}}}"#
        )
    );
}

#[test]
fn verifies_node_signed_refresh_token_and_rejects_type_confusion() {
    let codec = JwtCodec::new(TEST_SECRET);
    let refresh = codec
        .verify(NODE_REFRESH_TOKEN, TokenType::Refresh, NODE_JWT_IAT)
        .expect("Node refresh token must verify");
    assert_eq!(refresh.token_type, TokenType::Refresh);

    let error = codec
        .verify(NODE_REFRESH_TOKEN, TokenType::Access, NODE_JWT_IAT)
        .expect_err("refresh token is not an access token");
    assert_eq!(
        error,
        JwtVerifyError::WrongType {
            expected: TokenType::Access,
            actual: Some("refresh".to_owned()),
        }
    );
    assert_eq!(error.message(), "expected access, got refresh");
}

#[test]
fn expired_tokens_use_node_message_and_boundary() {
    let codec = JwtCodec::new(TEST_SECRET);
    // Node treats `exp <= now` as expired.
    assert_eq!(
        codec.verify(NODE_ACCESS_TOKEN, TokenType::Access, NODE_JWT_EXP),
        Err(JwtVerifyError::Expired)
    );
    assert_eq!(
        codec
            .verify(NODE_ACCESS_TOKEN, TokenType::Access, NODE_JWT_EXP)
            .map_err(|error| error.message()),
        Err("token expired".to_owned())
    );
}

#[test]
fn rejects_wrong_secret_and_garbage_as_invalid_token() {
    let error = JwtCodec::new("some-other-secret")
        .verify(NODE_ACCESS_TOKEN, TokenType::Access, NODE_JWT_IAT)
        .expect_err("wrong secret");
    assert_eq!(error.message(), "invalid token");
    let error = JwtCodec::new(TEST_SECRET)
        .verify("not.a.jwt", TokenType::Access, NODE_JWT_IAT)
        .expect_err("garbage");
    assert_eq!(error.message(), "invalid token");
}

#[tokio::test]
async fn service_issues_15m_access_and_7d_refresh_claims() {
    let clock = 1_700_000_000;
    let store = MemoryStore::new();
    let service = service_with(test_config(), store, Arc::new(FixedClock(clock)));
    let result = service
        .register("ttl@example.com", PASSWORD)
        .await
        .expect("register");

    let codec = JwtCodec::new(TEST_SECRET);
    let access = codec
        .verify(&result.access_token, TokenType::Access, clock + 1)
        .expect("access");
    let refresh = codec
        .verify(&result.refresh_token, TokenType::Refresh, clock + 1)
        .expect("refresh");

    assert_eq!(parse_ttl_seconds("15m"), Ok(900));
    assert_eq!(parse_ttl_seconds("7d"), Ok(604_800));
    assert_eq!(access.iat, clock);
    assert_eq!(access.exp - access.iat, 900);
    assert_eq!(refresh.iat, clock);
    assert_eq!(refresh.exp - refresh.iat, 604_800);
    assert_eq!(access.sub, result.user_id);
    assert_eq!(refresh.sub, result.user_id);
    assert_ne!(access.jti, refresh.jti);

    // Claim order and integer timestamps, as signed by this service.
    assert_eq!(
        payload_text(&result.access_token),
        format!(
            r#"{{"sub":"{}","email":"ttl@example.com","type":"access","jti":"{}","iat":{clock},"exp":{}}}"#,
            result.user_id,
            access.jti,
            clock + 900
        )
    );
}
