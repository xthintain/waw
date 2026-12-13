//! Password policy and bcrypt hashing.
//!
//! Port of `services/auth-service/src/business/password.ts`:
//!
//! - Policy: at least 8 characters, one ASCII letter, one ASCII digit.
//! - Messages are frozen exactly as returned by the Node service.
//! - Bcrypt cost is 10 and the **truncating** `bcrypt::hash` / `bcrypt::verify`
//!   functions are used on purpose. Node's bcrypt silently truncates passwords
//!   at 72 bytes; the `non_truncating_*` variants would reject existing users
//!   (AUDIT A-13, SPEC A1).
//!
//! JavaScript's `password.length` counts UTF-16 code units, so the policy
//! length check counts `encode_utf16()` units rather than Unicode scalar
//! values. That keeps astral-plane passwords on the same side of the 8
//! threshold as Node.

use thiserror::Error;

/// Bcrypt work factor used by the Node service.
pub const BCRYPT_COST: u32 = 10;

/// Policy message: fewer than 8 UTF-16 units.
pub const MESSAGE_TOO_SHORT: &str = "密码至少 8 位";
/// Policy message: no `[a-zA-Z]`.
pub const MESSAGE_NO_LETTER: &str = "密码需包含字母";
/// Policy message: no `[0-9]`.
pub const MESSAGE_NO_DIGIT: &str = "密码需包含数字";

/// Failure while hashing or verifying a password.
#[derive(Debug, Error)]
pub enum PasswordError {
    /// The bcrypt implementation rejected the input or hash.
    #[error("bcrypt error: {0}")]
    Bcrypt(#[from] bcrypt::BcryptError),
    /// The blocking worker failed (panic or runtime shutdown).
    #[error("password task failed: {0}")]
    Join(String),
}

/// Apply the password policy.
///
/// Returns the exact Node message on failure.
pub fn validate_password_policy(password: &str) -> Result<(), &'static str> {
    if password.encode_utf16().count() < 8 {
        return Err(MESSAGE_TOO_SHORT);
    }
    if !password.chars().any(|c| c.is_ascii_alphabetic()) {
        return Err(MESSAGE_NO_LETTER);
    }
    if !password.chars().any(|c| c.is_ascii_digit()) {
        return Err(MESSAGE_NO_DIGIT);
    }
    Ok(())
}

/// Hash a password with bcrypt cost 10 (truncating at 72 bytes, like Node).
///
/// bcrypt is CPU-bound, so the work runs on Tokio's blocking pool instead of
/// stalling the async runtime.
pub async fn hash_password(plain: impl Into<String>) -> Result<String, PasswordError> {
    let plain = plain.into();
    let hash = tokio::task::spawn_blocking(move || bcrypt::hash(plain, BCRYPT_COST))
        .await
        .map_err(|err| PasswordError::Join(err.to_string()))??;
    Ok(hash)
}

/// Verify a password against a stored bcrypt hash (truncating at 72 bytes).
pub async fn verify_password(
    plain: impl Into<String>,
    hash: impl Into<String>,
) -> Result<bool, PasswordError> {
    let plain = plain.into();
    let hash = hash.into();
    let matches = tokio::task::spawn_blocking(move || bcrypt::verify(plain, &hash))
        .await
        .map_err(|err| PasswordError::Join(err.to_string()))??;
    Ok(matches)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_short_passwords_with_node_message() {
        assert_eq!(validate_password_policy("a1"), Err(MESSAGE_TOO_SHORT));
        // 7 UTF-16 units: one below the threshold.
        assert_eq!(validate_password_policy("abcdef1"), Err(MESSAGE_TOO_SHORT));
        // 8 UTF-16 units is accepted.
        assert_eq!(validate_password_policy("abcdefg1"), Ok(()));
    }

    #[test]
    fn requires_an_ascii_letter_and_digit() {
        assert_eq!(validate_password_policy("12345678"), Err(MESSAGE_NO_LETTER));
        assert_eq!(validate_password_policy("abcdefgh"), Err(MESSAGE_NO_DIGIT));
        // Non-ASCII letters do not satisfy `[a-zA-Z]`.
        assert_eq!(
            validate_password_policy("密码密码密码密码1"),
            Err(MESSAGE_NO_LETTER)
        );
    }

    #[test]
    fn length_check_uses_utf16_units_like_javascript() {
        // Four astral emoji are 8 UTF-16 units (4 scalar values). With an
        // ASCII letter and digit the policy passes, matching JS `.length`.
        assert_eq!(validate_password_policy("😀😀😀😀a1"), Ok(()));
        // Three emoji (6 units) plus "a1" is 8 units.
        assert_eq!(validate_password_policy("😀😀😀a1"), Ok(()));
        // Two emoji (4 units) plus "a1" is 6 units: too short.
        assert_eq!(validate_password_policy("😀😀a1"), Err(MESSAGE_TOO_SHORT));
    }
}
