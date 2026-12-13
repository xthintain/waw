//! Shared application state used by every handler and middleware.

use std::sync::Arc;

use crate::auth::JwtVerifier;
use crate::config::GatewayConfig;
use crate::logging::{LogSink, TracingSink};
use crate::proxy::{build_http_client, HttpClient};

/// Cheap-to-clone state injected into the axum router.
#[derive(Clone)]
pub struct AppState {
    pub config: Arc<GatewayConfig>,
    pub logs: Arc<dyn LogSink>,
    pub verifier: Arc<JwtVerifier>,
    pub client: HttpClient,
}

impl AppState {
    pub fn new(config: GatewayConfig, logs: Arc<dyn LogSink>) -> Self {
        let verifier = Arc::new(JwtVerifier::new(config.jwt_secret.clone()));
        let client = build_http_client();
        Self {
            config: Arc::new(config),
            logs,
            verifier,
            client,
        }
    }

    /// Convenience constructor with the production tracing sink.
    pub fn with_tracing(config: GatewayConfig) -> Self {
        Self::new(config, Arc::new(TracingSink))
    }
}
