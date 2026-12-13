//! Auth business logic: local register/login, refresh rotation, OAuth stub.
//!
//! Port of `services/auth-service/src/business/auth.service.ts`. The service
//! depends on [`UserStore`] and [`Clock`] ports, never on axum or a concrete
//! repository, so behavior is unit-testable without a database and timestamps
//! are deterministic in tests.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use waw_contracts::AuthResult;
use waw_db::CreateUserInput;

use crate::config::AuthConfig;
use crate::error::{AuthError, AuthErrorCode};
use crate::jwt::{JwtCodec, TokenType};
use crate::password::{hash_password, validate_password_policy, verify_password};
use crate::store::UserStore;
use crate::token_hash::{hash_refresh_token, verify_refresh_token};

/// Injectable wall clock (seconds since the Unix epoch).
pub trait Clock: Send + Sync {
    /// Current time as whole Unix seconds, matching `Math.floor(Date.now()/1000)`.
    fn now_unix_seconds(&self) -> i64;
}

/// Production clock.
#[derive(Debug, Clone, Copy, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_unix_seconds(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0)
    }
}

/// Identity extracted from a verified access token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessIdentity {
    pub sub: String,
    pub email: String,
}

/// Auth service state: config, persistence port, and clock.
#[derive(Clone)]
pub struct AuthService {
    config: Arc<AuthConfig>,
    store: Arc<dyn UserStore>,
    clock: Arc<dyn Clock>,
    jwt: JwtCodec,
}

impl AuthService {
    /// Assemble the service around its ports.
    pub fn new(config: Arc<AuthConfig>, store: Arc<dyn UserStore>, clock: Arc<dyn Clock>) -> Self {
        let jwt = JwtCodec::new(config.jwt_secret.as_bytes());
        Self {
            config,
            store,
            clock,
            jwt,
        }
    }

    /// Register a local account and immediately issue a session.
    pub async fn register(&self, email: &str, password: &str) -> Result<AuthResult, AuthError> {
        let normalized = normalize_email(email)?;
        validate_password_policy(password)
            .map_err(|reason| AuthError::new(AuthErrorCode::WeakPassword, reason))?;
        if self
            .store
            .find_by_email(&normalized)
            .await
            .map_err(store_error)?
            .is_some()
        {
            return Err(AuthError::new(AuthErrorCode::UserExists, "该邮箱已注册"));
        }
        let password_hash = hash_password(password)
            .await
            .map_err(|err| AuthError::internal(err.to_string()))?;
        let user = self
            .store
            .create(CreateUserInput::local(normalized, password_hash))
            .await
            .map_err(store_error)?;
        self.issue_session(user.id, user.email).await
    }

    /// Verify local credentials and issue a session.
    pub async fn local_login(&self, email: &str, password: &str) -> Result<AuthResult, AuthError> {
        let normalized = normalize_email(email)?;
        let user = self
            .store
            .find_by_email(&normalized)
            .await
            .map_err(store_error)?;
        let Some(user) = user else {
            return Err(AuthError::invalid_credentials("邮箱或密码错误"));
        };
        let Some(password_hash) = user.password_hash.clone() else {
            return Err(AuthError::invalid_credentials("邮箱或密码错误"));
        };
        let matches = verify_password(password, password_hash)
            .await
            .map_err(|err| AuthError::internal(err.to_string()))?;
        if !matches {
            return Err(AuthError::invalid_credentials("邮箱或密码错误"));
        }
        self.issue_session(user.id, user.email).await
    }

    /// Validate a refresh token, rotate the stored digest, and reissue.
    pub async fn refresh(&self, refresh_token: &str) -> Result<AuthResult, AuthError> {
        let payload = self
            .jwt
            .verify(
                refresh_token,
                TokenType::Refresh,
                self.clock.now_unix_seconds(),
            )
            .map_err(|error| AuthError::bad_token(error.message()))?;

        let user = self
            .store
            .find_by_id(&payload.sub)
            .await
            .map_err(store_error)?;
        let Some(user) = user else {
            return Err(AuthError::bad_token("refresh session not found"));
        };
        let Some(stored_hash) = user.refresh_token_hash.as_deref() else {
            return Err(AuthError::bad_token("refresh session not found"));
        };
        if !verify_refresh_token(refresh_token, stored_hash) {
            // The digest was rotated (or the session revoked) since issuance.
            return Err(AuthError::bad_token("refresh token mismatch"));
        }
        self.issue_session(user.id, user.email).await
    }

    /// Verify an access token for `/auth/me` and the gateway.
    pub fn verify_access(&self, token: &str) -> Result<AccessIdentity, AuthError> {
        let payload = self
            .jwt
            .verify(token, TokenType::Access, self.clock.now_unix_seconds())
            .map_err(|error| AuthError::bad_token(error.message()))?;
        Ok(AccessIdentity {
            sub: payload.sub,
            email: payload.email,
        })
    }

    /// OAuth login stub. Always fails honestly: either the provider has no
    /// client id configured, or the strategy is not implemented yet.
    pub fn oauth_login(&self, provider: &str) -> Result<AuthResult, AuthError> {
        if !self
            .config
            .oauth_providers
            .iter()
            .any(|configured| configured == provider)
        {
            return Err(AuthError::new(
                AuthErrorCode::OauthUnconfigured,
                format!(
                    "OAuth provider \"{provider}\" 未配置（在 .env 填写 OAUTH_{}_CLIENT_ID/SECRET 后接入）",
                    provider.to_ascii_uppercase()
                ),
            ));
        }
        Err(AuthError::new(
            AuthErrorCode::OauthUnconfigured,
            format!("OAuth {provider} 策略待接入（passport-oauth2 流程）"),
        ))
    }

    async fn issue_session(&self, user_id: String, email: String) -> Result<AuthResult, AuthError> {
        let iat = self.clock.now_unix_seconds();
        let access_token = self.jwt.sign(
            &user_id,
            &email,
            TokenType::Access,
            self.config.access_ttl_seconds,
            iat,
            &uuid::Uuid::new_v4().to_string(),
        );
        let refresh_token = self.jwt.sign(
            &user_id,
            &email,
            TokenType::Refresh,
            self.config.refresh_ttl_seconds,
            iat,
            &uuid::Uuid::new_v4().to_string(),
        );
        let refresh_token_hash = hash_refresh_token(&refresh_token);
        let updated = self
            .store
            .update_refresh_token_hash(&user_id, Some(&refresh_token_hash))
            .await
            .map_err(store_error)?;
        if !updated {
            // Node would surface Prisma P2025 here and the controller maps
            // non-auth errors to 401.
            return Err(AuthError::internal(
                "user not found while storing the refresh token",
            ));
        }
        Ok(AuthResult {
            user_id,
            email,
            access_token,
            refresh_token,
        })
    }
}

fn store_error(error: waw_db::DbError) -> AuthError {
    AuthError::internal(error.to_string())
}

/// Trim, lowercase, and validate the email exactly like Node's
/// `normalizeEmail()`.
fn normalize_email(email: &str) -> Result<String, AuthError> {
    let normalized = email.trim().to_lowercase();
    if !is_valid_email(&normalized) {
        return Err(AuthError::invalid_credentials("邮箱格式不正确"));
    }
    Ok(normalized)
}

/// Mirror of `/^[^@\s]+@[^@\s]+\.[^@\s]+$/` on the trimmed value.
fn is_valid_email(value: &str) -> bool {
    if value.chars().any(char::is_whitespace) {
        return false;
    }
    let mut parts = value.split('@');
    let Some(local) = parts.next() else {
        return false;
    };
    let Some(domain) = parts.next() else {
        return false;
    };
    if parts.next().is_some() || local.is_empty() || domain.is_empty() {
        return false;
    }
    match domain.rfind('.') {
        Some(index) => index > 0 && index + 1 < domain.len(),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn email_normalization_matches_node() {
        assert_eq!(
            normalize_email("  Alice@Example.COM ").expect("valid"),
            "alice@example.com"
        );
        for invalid in [
            "",
            "not-an-email",
            "a@b",
            "a@.b",
            "a@b.",
            "@b.co",
            "a b@c.co",
        ] {
            let error = normalize_email(invalid).expect_err("invalid");
            assert_eq!(error.code, AuthErrorCode::InvalidCredentials);
            assert_eq!(error.message, "邮箱格式不正确");
        }
    }

    #[test]
    fn email_validation_matches_node_regex() {
        assert!(is_valid_email("a@b.co"));
        assert!(is_valid_email("a.b+c@sub.domain.co"));
        assert!(is_valid_email("a@b..co"));
        assert!(!is_valid_email("a@b"));
        assert!(!is_valid_email("a@@b.co"));
        assert!(!is_valid_email("a@b.c o"));
        assert!(!is_valid_email("a@.co"));
        assert!(!is_valid_email("a@b."));
    }
}
