//! Business-level auth errors and their HTTP mapping.
//!
//! Mirrors `services/auth-service/src/business/auth.service.ts` (`AuthError`)
//! and the controller's `toHttpError` switch:
//!
//! | code                 | Node exception      | status |
//! | -------------------- | ------------------- | ------ |
//! | `USER_EXISTS`        | `ConflictException` | 409    |
//! | `WEAK_PASSWORD`      | `BadRequestException` | 400  |
//! | `INVALID_CREDENTIALS`| `BadRequestException` | 400  |
//! | `BAD_TOKEN`          | `UnauthorizedException` | 401 |
//! | `OAUTH_UNCONFIGURED` | `BadRequestException` | 400  |
//! | anything else        | `UnauthorizedException` | 401 |
//!
//! Messages are carried verbatim; the HTTP layer nests them exactly like the
//! Node `AllExceptionsFilter` does.

use std::fmt;

/// Error codes used by the auth business layer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthErrorCode {
    /// Email/password rejected (also used for malformed email addresses).
    InvalidCredentials,
    /// Email already registered.
    UserExists,
    /// Password policy violation.
    WeakPassword,
    /// Access/refresh token invalid, expired, malformed, or wrong type.
    BadToken,
    /// OAuth provider not configured / strategy not implemented.
    OauthUnconfigured,
    /// Reserved for the `NOT_FOUND` code the Node enum keeps.
    NotFound,
    /// Unexpected backend failure. Node maps unknown errors to 401.
    Internal,
}

/// Business error with the exact client-facing message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthError {
    pub code: AuthErrorCode,
    pub message: String,
}

impl AuthError {
    /// Build an error with an explicit code.
    pub fn new(code: AuthErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    /// `INVALID_CREDENTIALS` (`400`).
    pub fn invalid_credentials(message: impl Into<String>) -> Self {
        Self::new(AuthErrorCode::InvalidCredentials, message)
    }

    /// `BAD_TOKEN` (`401`).
    pub fn bad_token(message: impl Into<String>) -> Self {
        Self::new(AuthErrorCode::BadToken, message)
    }

    /// Unexpected backend failure; Node's `toHttpError` default is 401.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(AuthErrorCode::Internal, message)
    }

    /// HTTP status assigned by the Node controller.
    pub fn status_code(&self) -> u16 {
        match self.code {
            AuthErrorCode::UserExists => 409,
            AuthErrorCode::WeakPassword
            | AuthErrorCode::InvalidCredentials
            | AuthErrorCode::OauthUnconfigured => 400,
            AuthErrorCode::BadToken | AuthErrorCode::NotFound | AuthErrorCode::Internal => 401,
        }
    }

    /// Nest's short description for the status (`HttpException` `error` field).
    pub fn error_label(&self) -> &'static str {
        match self.status_code() {
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            409 => "Conflict",
            422 => "Unprocessable Entity",
            _ => "Internal Server Error",
        }
    }
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AuthError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_codes_match_node_to_http_error() {
        assert_eq!(
            AuthError::new(AuthErrorCode::UserExists, "x").status_code(),
            409
        );
        assert_eq!(
            AuthError::new(AuthErrorCode::WeakPassword, "x").status_code(),
            400
        );
        assert_eq!(AuthError::invalid_credentials("x").status_code(), 400);
        assert_eq!(AuthError::bad_token("x").status_code(), 401);
        assert_eq!(
            AuthError::new(AuthErrorCode::OauthUnconfigured, "x").status_code(),
            400
        );
        assert_eq!(
            AuthError::new(AuthErrorCode::NotFound, "x").status_code(),
            401
        );
        assert_eq!(AuthError::internal("x").status_code(), 401);
    }

    #[test]
    fn labels_match_nest_descriptions() {
        assert_eq!(
            AuthError::new(AuthErrorCode::UserExists, "x").error_label(),
            "Conflict"
        );
        assert_eq!(
            AuthError::invalid_credentials("x").error_label(),
            "Bad Request"
        );
        assert_eq!(AuthError::bad_token("x").error_label(), "Unauthorized");
    }
}
