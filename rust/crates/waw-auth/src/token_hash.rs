//! Refresh-token hashing: SHA-256 hex plus constant-time comparison.
//!
//! Port of `services/auth-service/src/business/token-hash.ts`. Refresh tokens
//! are high-entropy JWTs, so they are stored as a SHA-256 digest rather than a
//! bcrypt hash: bcrypt's 72-byte input limit would make tokens sharing a
//! header+payload prefix compare equal. Comparison is constant time over the
//! same-length digests, mirroring Node's `crypto.timingSafeEqual`.

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Lowercase SHA-256 hex digest of the UTF-8 token bytes (64 characters).
pub fn hash_refresh_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        // Writing into a String cannot fail.
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// Compare a presented token against a stored digest without early exit.
///
/// A length mismatch is rejected before the comparison, exactly like Node
/// (`timingSafeEqual` throws on different lengths, so the TS code checks
/// first).
pub fn verify_refresh_token(token: &str, stored_hash: &str) -> bool {
    let candidate = hash_refresh_token(token);
    let left = candidate.as_bytes();
    let right = stored_hash.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    bool::from(left.ct_eq(right))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_to_lowercase_sha256_hex() {
        // FIPS 180-2 test vector: SHA-256("abc").
        assert_eq!(
            hash_refresh_token("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(hash_refresh_token("").len(), 64);
    }

    #[test]
    fn verifies_matching_and_rejects_mismatching_digests() {
        let token = "header.payload.signature";
        let hash = hash_refresh_token(token);
        assert!(verify_refresh_token(token, &hash));
        assert!(!verify_refresh_token("header.payload.other", &hash));
        // Uppercase digests are not produced by either implementation and must
        // not compare equal.
        assert!(!verify_refresh_token(token, &hash.to_ascii_uppercase()));
        // Length mismatch short-circuits without panicking.
        assert!(!verify_refresh_token(token, "short"));
        assert!(!verify_refresh_token(token, ""));
    }
}
