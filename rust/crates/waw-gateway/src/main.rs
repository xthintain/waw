//! Gateway binary entry point.
//!
//! This does not replace the Node gateway; it is the Phase 1 candidate and is
//! never started by tests.

use std::process::ExitCode;

use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    init_tracing();

    let config = match waw_gateway::GatewayConfig::from_env() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("gateway config failed: {error}");
            return ExitCode::FAILURE;
        }
    };

    match waw_gateway::run(config).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(target: "waw_gateway", "gateway stopped: {error}");
            ExitCode::FAILURE
        }
    }
}

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter)
        .try_init();
}
