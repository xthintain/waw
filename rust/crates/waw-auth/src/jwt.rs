//! HS256 JWT signing and verification with Node-compatible claims.
//!
//! Port of `services/auth-service/src/business/jwt.ts`. Tokens are signed with
//! Node's `jsonwebtoken` claim layout and verified with the same rules:
//!
//! - header `{"alg":"HS256","typ":"JWT"}`;
//! - payload `{"sub":...,"email":...,"type":...,"jti":...,"iat":...,"exp":...}`
//!   in that order (the order Node emits);
//! - `iat` / `exp` are integer seconds; `exp = iat + ttl`;
//! - expiry is checked with zero leeway (`now >= exp` is expired, like
//!   `jsonwebtoken`);
//! - the `type` claim is checked only after signature and expiry, and the
//!   failure messages match `JwtError` exactly.
//!
//! `jsonwebtoken` (the Rust crate) is deliberately not used: the claim order,
//! type-confusion messages, and malformed-payload behavior are observable, so
//! they are implemented explicitly on `hmac` + `sha2` the same way the Rust
//! gateway verifies access tokens.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use thiserror::Error;

type HmacSha256 = Hmac<Sha256>;

/// Default access-token TTL (`JWT_ACCESS_TTL`).
pub const DEFAULT_ACCESS_TTL: &str = "15m";
/// Default refresh-token TTL (`JWT_REFRESH_TTL`).
pub const DEFAULT_REFRESH_TTL: &str = "7d";

/// Frozen JOSE header bytes shared by every token the service signs.
const HEADER_JSON: &str = r#"{"alg":"HS256","typ":"JWT"}"#;

/// Token purpose; this is the `type` claim.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenType {
    /// Identity token used for authenticated requests.
    Access,
    /// Rotation token accepted only by `/auth/refresh`.
    Refresh,
}

impl TokenType {
    /// Wire spelling of the `type` claim.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Access => "access",
            Self::Refresh => "refresh",
        }
    }
}

/// Verified JWT payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JwtPayload {
    pub sub: String,
    pub email: String,
    pub token_type: TokenType,
    pub jti: String,
    pub iat: i64,
    pub exp: i64,
}

/// Verification failure. [`JwtVerifyError::message`] returns the exact string
/// Node's `JwtError` carries into `AuthError('BAD_TOKEN', ...)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JwtVerifyError {
    /// `exp` is reached (`token expired`).
    Expired,
    /// Signature, structure, algorithm, `exp`/`nbf` type, or decoding failed.
    Invalid,
    /// The payload is valid JSON but not an object.
    MalformedPayload,
    /// `sub` or `email` is not a string.
    MissingFields,
    /// Signature is valid but the `type` claim is not the expected one.
    WrongType {
        expected: TokenType,
        actual: Option<String>,
    },
}

impl JwtVerifyError {
    /// Client-facing message, byte-identical to the Node `JwtError` text.
    pub fn message(&self) -> String {
        match self {
            Self::Expired => "token expired".to_owned(),
            Self::Invalid => "invalid token".to_owned(),
            Self::MalformedPayload => "malformed payload".to_owned(),
            Self::MissingFields => "missing sub/email".to_owned(),
            Self::WrongType { expected, actual } => format!(
                "expected {}, got {}",
                expected.as_str(),
                actual.as_deref().unwrap_or("none")
            ),
        }
    }
}

/// HS256 codec bound to the shared `JWT_SECRET`.
#[derive(Clone)]
pub struct JwtCodec {
    secret: Vec<u8>,
}

impl JwtCodec {
    /// Build a codec. The secret is never logged or serialized.
    pub fn new(secret: impl AsRef<[u8]>) -> Self {
        Self {
            secret: secret.as_ref().to_vec(),
        }
    }

    /// Sign a token with the frozen claim order and integer timestamps.
    ///
    /// `iat` is supplied by the caller's clock so tests are deterministic.
    pub fn sign(
        &self,
        sub: &str,
        email: &str,
        token_type: TokenType,
        ttl_seconds: i64,
        iat: i64,
        jti: &str,
    ) -> String {
        let header = URL_SAFE_NO_PAD.encode(HEADER_JSON.as_bytes());
        let exp = iat.saturating_add(ttl_seconds);
        // Hand-built so the key order is exactly Node's:
        // sub, email, type, jti, iat, exp.
        let claims = format!(
            "{{\"sub\":{sub},\"email\":{email},\"type\":\"{ty}\",\"jti\":{jti},\"iat\":{iat},\"exp\":{exp}}}",
            sub = json_string(sub),
            email = json_string(email),
            ty = token_type.as_str(),
            jti = json_string(jti),
        );
        let payload = URL_SAFE_NO_PAD.encode(claims.as_bytes());
        let signing_input = format!("{header}.{payload}");
        let mut mac =
            HmacSha256::new_from_slice(&self.secret).expect("HMAC accepts keys of any length");
        mac.update(signing_input.as_bytes());
        let signature = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{signing_input}.{signature}")
    }

    /// Verify signature, expiry, token type, and identity claims.
    ///
    /// The checks run in `jsonwebtoken`'s order: signature, then `exp`/`nbf`,
    /// then `type`, then `sub`/`email`.
    pub fn verify(
        &self,
        token: &str,
        expected: TokenType,
        now_seconds: i64,
    ) -> Result<JwtPayload, JwtVerifyError> {
        let segments: Vec<&str> = token.split('.').collect();
        let (header_b64, payload_b64, signature_b64) = match segments.as_slice() {
            [header, payload, signature] => (*header, *payload, *signature),
            _ => return Err(JwtVerifyError::Invalid),
        };
        if header_b64.is_empty() || payload_b64.is_empty() || signature_b64.is_empty() {
            return Err(JwtVerifyError::Invalid);
        }

        let signature = decode_segment(signature_b64)?;
        let mut mac =
            HmacSha256::new_from_slice(&self.secret).map_err(|_| JwtVerifyError::Invalid)?;
        mac.update(format!("{header_b64}.{payload_b64}").as_bytes());
        // Constant-time signature comparison.
        mac.verify_slice(&signature)
            .map_err(|_| JwtVerifyError::Invalid)?;

        let header = decode_json(header_b64)?;
        if header.get("alg").and_then(Value::as_str) != Some("HS256") {
            return Err(JwtVerifyError::Invalid);
        }

        let payload_json = decode_json(payload_b64)?;
        let Some(object) = payload_json.as_object() else {
            return Err(JwtVerifyError::MalformedPayload);
        };

        let now = now_seconds as f64;
        if let Some(exp) = object.get("exp") {
            let exp = exp.as_f64().ok_or(JwtVerifyError::Invalid)?;
            if now >= exp {
                return Err(JwtVerifyError::Expired);
            }
        }
        if let Some(nbf) = object.get("nbf") {
            let nbf = nbf.as_f64().ok_or(JwtVerifyError::Invalid)?;
            if now < nbf {
                return Err(JwtVerifyError::Invalid);
            }
        }

        let type_value = object.get("type");
        if type_value.and_then(Value::as_str) != Some(expected.as_str()) {
            let actual = match type_value {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => Some(value.clone()),
                Some(other) => Some(other.to_string()),
            };
            return Err(JwtVerifyError::WrongType { expected, actual });
        }

        let sub = object
            .get("sub")
            .and_then(Value::as_str)
            .ok_or(JwtVerifyError::MissingFields)?
            .to_owned();
        let email = object
            .get("email")
            .and_then(Value::as_str)
            .ok_or(JwtVerifyError::MissingFields)?
            .to_owned();

        Ok(JwtPayload {
            sub,
            email,
            token_type: expected,
            jti: object
                .get("jti")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            iat: numeric_claim(object, "iat"),
            exp: numeric_claim(object, "exp"),
        })
    }
}

/// Invalid timespan string.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("invalid timespan: {0:?}")]
pub struct TtlError(pub String);

/// Parse a `jsonwebtoken`-style TTL string into whole seconds.
///
/// Node passes the string through the `ms` package and then floors
/// milliseconds to seconds:
/// - `15m` → 900, `7d` → 604800;
/// - a bare number is milliseconds (`900` → 0 seconds), matching `ms`.
///
/// Units: `ms`, `s`, `m`, `h`, `d`, `w`, `y` (case-insensitive, plus the
/// common long spellings). Fractional values are accepted and floored.
pub fn parse_ttl_seconds(raw: &str) -> Result<i64, TtlError> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Err(TtlError(raw.to_owned()));
    }
    let split_at = trimmed
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(trimmed.len());
    let (number, unit) = trimmed.split_at(split_at);
    if number.is_empty()
        || number == "."
        || number.ends_with('.')
        || number.matches('.').count() > 1
    {
        return Err(TtlError(raw.to_owned()));
    }
    let value: f64 = number.parse().map_err(|_| TtlError(raw.to_owned()))?;
    if !value.is_finite() || value < 0.0 {
        return Err(TtlError(raw.to_owned()));
    }
    let millis_per_unit = match unit {
        "" | "ms" => 1.0,
        "s" | "sec" | "secs" | "second" | "seconds" => 1_000.0,
        "m" | "min" | "mins" | "minute" | "minutes" => 60_000.0,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3_600_000.0,
        "d" | "day" | "days" => 86_400_000.0,
        "w" | "week" | "weeks" => 604_800_000.0,
        "y" | "yr" | "yrs" | "year" | "years" => 31_557_600_000.0,
        _ => return Err(TtlError(raw.to_owned())),
    };
    let seconds = (value * millis_per_unit / 1_000.0).floor();
    if !seconds.is_finite() || seconds < 0.0 || seconds > i64::MAX as f64 {
        return Err(TtlError(raw.to_owned()));
    }
    Ok(seconds as i64)
}

fn json_string(value: &str) -> String {
    serde_json::to_string(value).expect("serializing a string cannot fail")
}

fn decode_segment(segment: &str) -> Result<Vec<u8>, JwtVerifyError> {
    let trimmed = segment.trim_end_matches('=');
    URL_SAFE_NO_PAD
        .decode(trimmed)
        .map_err(|_| JwtVerifyError::Invalid)
}

fn decode_json(segment: &str) -> Result<Value, JwtVerifyError> {
    let bytes = decode_segment(segment)?;
    serde_json::from_slice(&bytes).map_err(|_| JwtVerifyError::Invalid)
}

fn numeric_claim(object: &serde_json::Map<String, Value>, name: &str) -> i64 {
    match object.get(name) {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|value| value as i64))
            .unwrap_or(0),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SECRET: &str = "test-secret-with-enough-entropy-aaaaaaaaaaaaaa";

    fn sign_with_iat(ttl: i64, iat: i64) -> String {
        JwtCodec::new(SECRET).sign(
            "u1",
            "alice@example.com",
            TokenType::Access,
            ttl,
            iat,
            "jti-1",
        )
    }

    fn decode_payload_json(token: &str) -> String {
        let segment = token.split('.').nth(1).expect("payload segment");
        let bytes = URL_SAFE_NO_PAD.decode(segment).expect("base64url");
        String::from_utf8(bytes).expect("utf-8")
    }

    fn sign_custom(header: Value, claims: Value) -> String {
        let header_b64 = URL_SAFE_NO_PAD.encode(header.to_string().as_bytes());
        let payload_b64 = URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes());
        let mut mac = HmacSha256::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(format!("{header_b64}.{payload_b64}").as_bytes());
        let signature = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{header_b64}.{payload_b64}.{signature}")
    }

    #[test]
    fn claim_order_and_values_match_node() {
        let token = sign_with_iat(900, 1_765_500_000);
        assert_eq!(
            decode_payload_json(&token),
            r#"{"sub":"u1","email":"alice@example.com","type":"access","jti":"jti-1","iat":1765500000,"exp":1765500900}"#
        );
        let header = token.split('.').next().unwrap();
        assert_eq!(
            URL_SAFE_NO_PAD.decode(header).unwrap(),
            br#"{"alg":"HS256","typ":"JWT"}"#
        );
    }

    #[test]
    fn roundtrip_returns_claims() {
        let token = sign_with_iat(900, 1_000);
        let payload = JwtCodec::new(SECRET)
            .verify(&token, TokenType::Access, 1_100)
            .expect("valid");
        assert_eq!(payload.sub, "u1");
        assert_eq!(payload.email, "alice@example.com");
        assert_eq!(payload.token_type, TokenType::Access);
        assert_eq!(payload.jti, "jti-1");
        assert_eq!(payload.iat, 1_000);
        assert_eq!(payload.exp, 1_900);
    }

    #[test]
    fn expiry_uses_node_zero_leeway_semantics() {
        let token = sign_with_iat(900, 1_000);
        let codec = JwtCodec::new(SECRET);
        assert!(codec.verify(&token, TokenType::Access, 1_899).is_ok());
        assert_eq!(
            codec.verify(&token, TokenType::Access, 1_900),
            Err(JwtVerifyError::Expired)
        );
        assert_eq!(
            codec.verify(&token, TokenType::Access, 2_000),
            Err(JwtVerifyError::Expired)
        );
    }

    #[test]
    fn type_confusion_has_node_messages() {
        let token = JwtCodec::new(SECRET).sign(
            "u1",
            "alice@example.com",
            TokenType::Refresh,
            900,
            1_000,
            "jti-r",
        );
        let error = JwtCodec::new(SECRET)
            .verify(&token, TokenType::Access, 1_100)
            .expect_err("wrong type");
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
    fn missing_type_reports_none() {
        let claims = json!({
            "sub": "u1",
            "email": "a@b.co",
            "iat": 1_000,
            "exp": 2_000,
        });
        let token = sign_custom(json!({"alg": "HS256", "typ": "JWT"}), claims);
        let error = JwtCodec::new(SECRET)
            .verify(&token, TokenType::Refresh, 1_100)
            .expect_err("missing type");
        assert_eq!(error.message(), "expected refresh, got none");
    }

    #[test]
    fn rejects_wrong_secret_and_tampering() {
        let token = sign_with_iat(900, 1_000);
        assert_eq!(
            JwtCodec::new("other-secret").verify(&token, TokenType::Access, 1_100),
            Err(JwtVerifyError::Invalid)
        );
        let mut chars: Vec<char> = token.chars().collect();
        let last = chars.len() - 1;
        chars[last] = if chars[last] == 'A' { 'B' } else { 'A' };
        let tampered: String = chars.into_iter().collect();
        assert_eq!(
            JwtCodec::new(SECRET).verify(&tampered, TokenType::Access, 1_100),
            Err(JwtVerifyError::Invalid)
        );
    }

    #[test]
    fn rejects_alg_none_and_non_hs256_headers() {
        let claims = json!({"sub": "u1", "email": "a@b.co", "type": "access"});
        let header = json!({"alg": "none", "typ": "JWT"});
        let header_b64 = URL_SAFE_NO_PAD.encode(header.to_string().as_bytes());
        let payload_b64 = URL_SAFE_NO_PAD.encode(claims.to_string().as_bytes());
        let token = format!("{header_b64}.{payload_b64}.");
        assert_eq!(
            JwtCodec::new(SECRET).verify(&token, TokenType::Access, 1_100),
            Err(JwtVerifyError::Invalid)
        );

        let token = sign_custom(json!({"alg": "HS512", "typ": "JWT"}), claims);
        assert_eq!(
            JwtCodec::new(SECRET).verify(&token, TokenType::Access, 1_100),
            Err(JwtVerifyError::Invalid)
        );
    }

    #[test]
    fn rejects_malformed_tokens() {
        let codec = JwtCodec::new(SECRET);
        for token in ["", "not-a-jwt", "a.b", "a.b.c.d", "a..c"] {
            assert_eq!(
                codec.verify(token, TokenType::Access, 0),
                Err(JwtVerifyError::Invalid),
                "token {token:?}"
            );
        }
    }

    #[test]
    fn rejects_non_object_payload_and_missing_fields() {
        let header = json!({"alg": "HS256", "typ": "JWT"});
        let array_token = sign_custom(header.clone(), json!(["not", "an", "object"]));
        assert_eq!(
            JwtCodec::new(SECRET).verify(&array_token, TokenType::Access, 0),
            Err(JwtVerifyError::MalformedPayload)
        );

        let missing_email = json!({"sub": "u1", "email": 7, "type": "access"});
        let token = sign_custom(header, missing_email);
        assert_eq!(
            JwtCodec::new(SECRET).verify(&token, TokenType::Access, 0),
            Err(JwtVerifyError::MissingFields)
        );
    }

    #[test]
    fn respects_nbf_like_jsonwebtoken() {
        let claims = json!({
            "sub": "u1",
            "email": "a@b.co",
            "type": "access",
            "nbf": 2_000,
            "exp": 3_000,
        });
        let token = sign_custom(json!({"alg": "HS256", "typ": "JWT"}), claims);
        let codec = JwtCodec::new(SECRET);
        assert_eq!(
            codec.verify(&token, TokenType::Access, 1_999),
            Err(JwtVerifyError::Invalid)
        );
        assert!(codec.verify(&token, TokenType::Access, 2_000).is_ok());
    }

    #[test]
    fn parses_node_ttl_strings() {
        assert_eq!(parse_ttl_seconds("15m"), Ok(900));
        assert_eq!(parse_ttl_seconds("7d"), Ok(604_800));
        assert_eq!(parse_ttl_seconds("1h"), Ok(3_600));
        assert_eq!(parse_ttl_seconds("30s"), Ok(30));
        assert_eq!(parse_ttl_seconds("1w"), Ok(604_800));
        // `ms` semantics: a bare number is milliseconds, floored to seconds.
        assert_eq!(parse_ttl_seconds("900"), Ok(0));
        assert_eq!(parse_ttl_seconds("1500"), Ok(1));
        assert_eq!(parse_ttl_seconds("1.5s"), Ok(1));
        for invalid in ["", "-1m", "abc", "1x", "1e3", ".", "1.", "1..2"] {
            assert!(
                parse_ttl_seconds(invalid).is_err(),
                "expected {invalid:?} to be rejected"
            );
        }
    }
}
