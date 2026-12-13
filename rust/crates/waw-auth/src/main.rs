//! `waw-auth` binary: resolve config, assert the auth schema, serve `/auth/*`.
//!
//! Startup order is deliberate:
//! 1. read configuration from the process environment (never disk);
//! 2. connect PostgreSQL with the Prisma `?schema=` parameter stripped;
//! 3. resolve and assert the effective `"User"` schema with
//!    `current_schema()` / `to_regclass` through `waw-db` — an ambiguous or
//!    missing relation aborts startup instead of guessing;
//! 4. bind `0.0.0.0:$PORT` (Node default `3002`) and serve.

use std::process::ExitCode;
use std::sync::Arc;

use waw_auth::api;
use waw_auth::config::AuthConfig;
use waw_auth::service::{AuthService, SystemClock};
use waw_auth::store::DbUserStore;
use waw_db::{AuthUserRepository, Db};

#[tokio::main]
async fn main() -> ExitCode {
    init_tracing();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(
                event = "auth.startup.failed",
                error = %error,
                "auth-service startup failed"
            );
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = AuthConfig::from_env()?;
    let port = config.port;

    let db = Db::connect(&config.database_url).await?;
    let current_schema = db.current_schema().await?;
    let repository = AuthUserRepository::connect(db).await?;
    tracing::info!(
        event = "auth.schema.resolved",
        current_schema = current_schema.as_deref().unwrap_or("<none>"),
        auth_schema = repository.auth_schema(),
        "auth schema resolved"
    );

    let service = Arc::new(AuthService::new(
        Arc::new(config),
        Arc::new(DbUserStore::new(repository)),
        Arc::new(SystemClock),
    ));
    let app = api::router(service);

    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!(event = "auth.start", port = port, "auth-service listening");
    axum::serve(listener, app).await?;
    Ok(())
}

fn init_tracing() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter)
        .with_current_span(false)
        .with_span_list(false)
        .try_init();
}
