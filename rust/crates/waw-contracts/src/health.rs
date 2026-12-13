//! `/health` response bodies, frozen per service.
//!
//! Both services build the body from Fastify's per-request id:
//! - `services/auth-service/src/api/health.controller.ts` → `service: "auth-service"`
//! - `services/gateway/src/api/health.controller.ts` → `service: "gateway"`
//!
//! The only value that may differ between two invocations is `requestId`
//! (`genReqId: () => randomUUID()`); the conformance harness must normalize
//! exactly that key and nothing else. The fixture
//! (`docx/fixtures/contracts/health.json`) records the allow-list explicitly.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Frozen HTTP path for both services' health probes.
pub const HEALTH_PATH: &str = "/health";
/// Healthy status literal.
pub const HEALTH_STATUS_OK: &str = "ok";
/// `service` value for the auth-service health body.
pub const AUTH_SERVICE_HEALTH_SERVICE: &str = "auth-service";
/// `service` value for the gateway health body.
pub const GATEWAY_HEALTH_SERVICE: &str = "gateway";
/// The complete normalization allow-list for health bodies.
pub const HEALTH_NORMALIZATION_ALLOW_LIST: [&str; 1] = ["requestId"];

/// Exact JSON body returned by `GET /health`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthBody {
    pub status: String,
    /// Fastify `req.id` (UUID v4 in production). Per-request, never compared
    /// literally between Node and Rust.
    pub request_id: String,
    pub service: String,
}

impl HealthBody {
    /// Body for the auth-service process.
    pub fn auth_service(request_id: impl Into<String>) -> Self {
        Self {
            status: HEALTH_STATUS_OK.to_owned(),
            request_id: request_id.into(),
            service: AUTH_SERVICE_HEALTH_SERVICE.to_owned(),
        }
    }

    /// Body for the gateway process.
    pub fn gateway(request_id: impl Into<String>) -> Self {
        Self {
            status: HEALTH_STATUS_OK.to_owned(),
            request_id: request_id.into(),
            service: GATEWAY_HEALTH_SERVICE.to_owned(),
        }
    }
}

/// Recorded normalization rule from the fixture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthNormalization {
    /// Top-level body keys a conformance run may replace. Must stay exactly
    /// `["requestId"]`.
    pub allow_list: Vec<String>,
    /// Replacement value used for every allow-listed key.
    pub replacement: String,
    pub note: String,
}

impl HealthNormalization {
    /// Replace allow-listed top-level keys in place. No other key is read,
    /// removed, or reordered, so a real regression in `status` / `service`
    /// still fails the comparison.
    pub fn apply_to(&self, body: &mut Map<String, Value>) {
        for key in &self.allow_list {
            if body.contains_key(key) {
                body.insert(key.clone(), Value::String(self.replacement.clone()));
            }
        }
    }
}

/// One frozen endpoint observation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthEndpoint {
    pub method: String,
    pub path: String,
    pub status: u16,
    pub body: HealthBody,
}

/// The two service-side health observations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthEndpoints {
    pub auth_service: HealthEndpoint,
    pub gateway: HealthEndpoint,
}

/// Controller files the frozen bodies were taken from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthSources {
    pub auth_service: String,
    pub gateway: String,
}

/// `docx/fixtures/contracts/health.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthFixture {
    pub schema: String,
    pub normalization: HealthNormalization,
    pub endpoints: HealthEndpoints,
    pub sources: HealthSources,
}
