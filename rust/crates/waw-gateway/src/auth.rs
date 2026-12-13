//! JWT extraction/verification compatible with the existing auth-service.
//!
//! The Node gateway verifies access tokens locally with `jsonwebtoken`
//! (`services/gateway/src/business/jwt-verifier.ts`):
//! - HS256, shared `JWT_SECRET`
//! - `exp` / `nbf` validated when present, zero leeway
//! - payload must be an object with `type === "access"` and string `sub` /
//!   `email`
//!
//! The verifier is implemented directly on `hmac` + `sha2` so the exact claim
//! rules are visible, there is no implicit algorithm confusion, and no extra
//! crypto backend decision leaks into the build. `alg: "none"` and any
//! non-HS256 header are rejected before the payload is trusted.

use base64::Engine;
use hmac::{Hmac, Mac};
use http::header::{HeaderMap, AUTHORIZATION};
use http::Method;
use serde_json::Value;
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

/// Request id attached to every request by the request-id middleware.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestId(pub String);

/// Verified access-token identity, mirroring `VerifiedUser` in Node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedUser {
    pub sub: String,
    pub email: String,
}

/// Verification failure. Messages match the Node messages observed by clients.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthError {
    /// Signature, structure, expiry, or claim shape is invalid.
    InvalidOrExpired,
    /// Signature is valid but this is not an access token.
    NotAccess,
}

impl AuthError {
    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidOrExpired => "invalid or expired token",
            Self::NotAccess => "not a valid access token",
        }
    }
}

/// HS256 access-token verifier.
pub struct JwtVerifier {
    secret: Vec<u8>,
}

impl JwtVerifier {
    pub fn new(secret: impl Into<Vec<u8>>) -> Self {
        Self {
            secret: secret.into(),
        }
    }

    /// Verify a compact JWS and return the identity claims.
    pub fn verify(&self, token: &str) -> Result<VerifiedUser, AuthError> {
        let mut segments = token.split('.');
        let (Some(header_b64), Some(payload_b64), Some(signature_b64), None) = (
            segments.next(),
            segments.next(),
            segments.next(),
            segments.next(),
        ) else {
            return Err(AuthError::InvalidOrExpired);
        };
        if header_b64.is_empty() || payload_b64.is_empty() || signature_b64.is_empty() {
            return Err(AuthError::InvalidOrExpired);
        }

        let signature = decode_segment(signature_b64)?;
        let signing_input = format!("{header_b64}.{payload_b64}");
        let mut mac =
            HmacSha256::new_from_slice(&self.secret).map_err(|_| AuthError::InvalidOrExpired)?;
        mac.update(signing_input.as_bytes());
        // Constant-time comparison.
        mac.verify_slice(&signature)
            .map_err(|_| AuthError::InvalidOrExpired)?;

        let header = decode_json(header_b64)?;
        if header.get("alg").and_then(Value::as_str) != Some("HS256") {
            return Err(AuthError::InvalidOrExpired);
        }

        let payload = decode_json(payload_b64)?;
        let object = payload.as_object().ok_or(AuthError::InvalidOrExpired)?;

        if object.get("type").and_then(Value::as_str) != Some("access") {
            return Err(AuthError::NotAccess);
        }
        let sub = object
            .get("sub")
            .and_then(Value::as_str)
            .ok_or(AuthError::InvalidOrExpired)?
            .to_owned();
        let email = object
            .get("email")
            .and_then(Value::as_str)
            .ok_or(AuthError::InvalidOrExpired)?
            .to_owned();

        let now = now_seconds();
        if let Some(exp) = numeric_claim(object, "exp")? {
            if now >= exp {
                return Err(AuthError::InvalidOrExpired);
            }
        }
        if let Some(nbf) = numeric_claim(object, "nbf")? {
            if now < nbf {
                return Err(AuthError::InvalidOrExpired);
            }
        }

        Ok(VerifiedUser { sub, email })
    }
}

fn decode_segment(segment: &str) -> Result<Vec<u8>, AuthError> {
    let trimmed = segment.trim_end_matches('=');
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(trimmed)
        .map_err(|_| AuthError::InvalidOrExpired)
}

fn decode_json(segment: &str) -> Result<Value, AuthError> {
    let bytes = decode_segment(segment)?;
    serde_json::from_slice(&bytes).map_err(|_| AuthError::InvalidOrExpired)
}

/// `exp` / `nbf` must be numbers when present; a string or object is invalid,
/// matching `jsonwebtoken`'s validation.
fn numeric_claim(
    object: &serde_json::Map<String, Value>,
    name: &str,
) -> Result<Option<f64>, AuthError> {
    match object.get(name) {
        None => Ok(None),
        Some(Value::Number(number)) => number.as_f64().map(Some).ok_or(AuthError::InvalidOrExpired),
        Some(_) => Err(AuthError::InvalidOrExpired),
    }
}

fn now_seconds() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(0.0)
}

/// Extract `Bearer <token>` from the `Authorization` header.
///
/// Prefix matching is case-sensitive, exactly like the Node guard
/// (`auth.startsWith('Bearer ')`).
pub fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
}

/// Resolve the per-request id.
///
/// `x-request-id` (set by the web client) wins, then Fastify's default
/// `request-id` header, then a fresh UUID v4. Only the value is used; the
/// query string is not involved.
pub fn request_id_from_headers(headers: &HeaderMap) -> String {
    for name in ["x-request-id", "request-id"] {
        if let Some(value) = headers.get(name).and_then(|value| value.to_str().ok()) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return trimmed.to_owned();
            }
        }
    }
    uuid::Uuid::new_v4().to_string()
}

/// Routes that the Node gateway marks `@Public()`.
///
/// Everything else under `/api` requires a Bearer access token. `/agent` is
/// not part of this list because the Node WS proxy never guards the upgrade;
/// agent-service validates `?token=` itself.
pub fn is_public_api_request(method: &Method, pathname: &str) -> bool {
    if method == Method::OPTIONS {
        return true;
    }
    match (method, pathname) {
        (&Method::POST, "/api/auth/local/register")
        | (&Method::POST, "/api/auth/local/login")
        | (&Method::POST, "/api/auth/refresh")
        | (&Method::POST, "/api/client-logs") => true,
        (_, path) => path.starts_with("/api/auth/oauth/"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;

    fn b64(bytes: &[u8]) -> String {
        URL_SAFE_NO_PAD.encode(bytes)
    }

    fn sign(secret: &str, header: Value, claims: Value) -> String {
        let header_b64 = b64(header.to_string().as_bytes());
        let payload_b64 = b64(claims.to_string().as_bytes());
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(format!("{header_b64}.{payload_b64}").as_bytes());
        let signature = b64(&mac.finalize().into_bytes());
        format!("{header_b64}.{payload_b64}.{signature}")
    }

    fn access_claims() -> Value {
        let now = now_seconds();
        serde_json::json!({
            "sub": "user-1",
            "email": "user@example.com",
            "type": "access",
            "jti": "jti-1",
            "iat": now,
            "exp": now + 3600.0,
        })
    }

    fn header() -> Value {
        serde_json::json!({"alg": "HS256", "typ": "JWT"})
    }

    #[test]
    fn accepts_existing_access_token() {
        let verifier = JwtVerifier::new("shared-secret");
        let token = sign("shared-secret", header(), access_claims());
        let user = verifier.verify(&token).expect("valid token");
        assert_eq!(user.sub, "user-1");
        assert_eq!(user.email, "user@example.com");
    }

    #[test]
    fn rejects_wrong_secret() {
        let verifier = JwtVerifier::new("shared-secret");
        let token = sign("other-secret", header(), access_claims());
        assert_eq!(verifier.verify(&token), Err(AuthError::InvalidOrExpired));
    }

    #[test]
    fn rejects_refresh_tokens() {
        let verifier = JwtVerifier::new("shared-secret");
        let mut claims = access_claims();
        claims["type"] = Value::String("refresh".to_owned());
        let token = sign("shared-secret", header(), claims);
        assert_eq!(verifier.verify(&token), Err(AuthError::NotAccess));
    }

    #[test]
    fn rejects_expired_tokens() {
        let verifier = JwtVerifier::new("shared-secret");
        let mut claims = access_claims();
        claims["exp"] = Value::from(now_seconds() - 10.0);
        let token = sign("shared-secret", header(), claims);
        assert_eq!(verifier.verify(&token), Err(AuthError::InvalidOrExpired));
    }

    #[test]
    fn rejects_alg_none() {
        let verifier = JwtVerifier::new("shared-secret");
        let header_b64 = b64(br#"{"alg":"none","typ":"JWT"}"#);
        let payload_b64 = b64(access_claims().to_string().as_bytes());
        let token = format!("{header_b64}.{payload_b64}.");
        assert_eq!(verifier.verify(&token), Err(AuthError::InvalidOrExpired));
    }

    #[test]
    fn rejects_malformed_tokens() {
        let verifier = JwtVerifier::new("shared-secret");
        assert_eq!(
            verifier.verify("not-a-jwt"),
            Err(AuthError::InvalidOrExpired)
        );
        assert_eq!(verifier.verify(""), Err(AuthError::InvalidOrExpired));
    }

    #[test]
    fn request_id_prefers_x_request_id_then_generates_uuid() {
        let mut headers = HeaderMap::new();
        headers.insert("request-id", "fastify-id".parse().unwrap());
        assert_eq!(request_id_from_headers(&headers), "fastify-id");
        headers.insert("x-request-id", "client-id".parse().unwrap());
        assert_eq!(request_id_from_headers(&headers), "client-id");

        let generated = request_id_from_headers(&HeaderMap::new());
        assert!(uuid::Uuid::parse_str(&generated).is_ok());
    }

    #[test]
    fn public_routes_match_node_decorators() {
        assert!(is_public_api_request(
            &Method::POST,
            "/api/auth/local/login"
        ));
        assert!(is_public_api_request(&Method::POST, "/api/auth/refresh"));
        assert!(is_public_api_request(
            &Method::GET,
            "/api/auth/oauth/github"
        ));
        assert!(is_public_api_request(&Method::OPTIONS, "/api/sessions"));
        assert!(!is_public_api_request(&Method::GET, "/api/sessions"));
        assert!(!is_public_api_request(
            &Method::GET,
            "/api/auth/local/login"
        ));
    }
}
