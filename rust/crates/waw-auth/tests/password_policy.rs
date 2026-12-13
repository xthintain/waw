//! Password policy parity with `services/auth-service/src/business/password.ts`.

use waw_auth::password::{
    hash_password, validate_password_policy, verify_password, BCRYPT_COST, MESSAGE_NO_DIGIT,
    MESSAGE_NO_LETTER, MESSAGE_TOO_SHORT,
};

#[test]
fn policy_messages_are_frozen() {
    assert_eq!(
        validate_password_policy("a1"),
        Err(MESSAGE_TOO_SHORT),
        "short passwords use the Node message"
    );
    assert_eq!(validate_password_policy("12345678"), Err(MESSAGE_NO_LETTER));
    assert_eq!(validate_password_policy("abcdefgh"), Err(MESSAGE_NO_DIGIT));
    assert_eq!(validate_password_policy("abcdefg1"), Ok(()));
}

#[test]
fn policy_requires_ascii_letter_and_digit() {
    // Unicode letters/digits do not satisfy /[a-zA-Z]/ and /[0-9]/.
    assert_eq!(
        validate_password_policy("密码密码密码密1"),
        Err(MESSAGE_NO_LETTER)
    );
    assert_eq!(
        validate_password_policy("abcdefgh１"),
        Err(MESSAGE_NO_DIGIT),
        "fullwidth digit is not [0-9]"
    );
    assert_eq!(validate_password_policy("密码密码Abc1"), Ok(()));
}

#[test]
fn policy_length_counts_utf16_units_like_javascript() {
    // 4 astral emoji = 8 UTF-16 units; JS `.length` is 8, so Node accepts.
    assert_eq!(validate_password_policy("😀😀😀😀a1"), Ok(()));
    // 3 emoji = 6 units + "a1" = 8 units.
    assert_eq!(validate_password_policy("😀😀😀a1"), Ok(()));
    // 2 emoji = 4 units + "a1" = 6 units.
    assert_eq!(validate_password_policy("😀😀a1"), Err(MESSAGE_TOO_SHORT));
}

#[tokio::test]
async fn bcrypt_uses_cost_10_and_roundtrips() {
    assert_eq!(BCRYPT_COST, 10);
    let hash = hash_password("password1").await.expect("hash");
    // `$2b$10$...` — the same version/cost segment Node's bcrypt writes.
    let segments: Vec<&str> = hash.split('$').collect();
    assert_eq!(segments.len(), 4, "invalid bcrypt hash shape: {hash}");
    assert_eq!(segments[1], "2b");
    assert_eq!(segments[2], "10");

    assert!(verify_password("password1", &hash).await.expect("verify"));
    assert!(!verify_password("password2", &hash).await.expect("verify"));
}

#[tokio::test]
async fn verification_rejects_invalid_hashes_without_panicking() {
    assert!(verify_password("password1", "not-a-bcrypt-hash")
        .await
        .is_err());
}
