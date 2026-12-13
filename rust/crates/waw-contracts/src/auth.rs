//! Authentication contract returned by auth-service and consumed by the web
//! shell / gateway.
//!
//! Mirrors `packages/shared-types/src/auth.ts` (`AuthResult`), the only
//! cross-service auth shape. Request DTOs and JWT claims are auth-service
//! internals and are not part of this shared wire surface.

use serde::{Deserialize, Serialize};

/// Credentials issued by `register` / `login`, and the shape returned by
/// `refresh` after rotation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthResult {
    pub user_id: String,
    pub email: String,
    pub access_token: String,
    pub refresh_token: String,
}
