//! Router assembly and process entry point.

use std::time::Instant;

use axum::extract::{Request, State};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{any, get};
use axum::Router;
use tokio::net::TcpListener;
use tower_http::cors::CorsLayer;
use tower_http::limit::RequestBodyLimitLayer;

use crate::auth::{request_id_from_headers, RequestId};
use crate::config::GatewayConfig;
use crate::guard;
use crate::health;
use crate::logging::LogRecord;
use crate::proxy;
use crate::spa;
use crate::state::AppState;
use crate::ws;

/// Build the full gateway router.
///
/// Layer order (outermost first): CORS → request id → access log → route
/// guard → body limit → handler. The guard only wraps `/api`; `/agent` is
/// validated by agent-service exactly like the Node proxy.
pub fn build_router(state: AppState) -> Router {
    let body_limit = state.config.body_limit_bytes;

    let api = Router::new()
        .route("/api", any(proxy::api_proxy))
        .route("/api/{*rest}", any(proxy::api_proxy))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            guard::require_access_token,
        ))
        .route_layer(RequestBodyLimitLayer::new(body_limit));

    Router::new()
        .route("/health", get(health::health))
        .route("/agent", any(ws::agent_ws_proxy))
        .route("/agent/{*rest}", any(ws::agent_ws_proxy))
        .merge(api)
        .fallback(spa::serve_spa)
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(state.clone(), access_log))
        .layer(middleware::from_fn(request_id_middleware))
        .layer(cors_layer(state.config.cors_permissive))
}

fn cors_layer(permissive: bool) -> CorsLayer {
    if permissive {
        CorsLayer::permissive()
    } else {
        CorsLayer::new()
    }
}

async fn request_id_middleware(mut request: Request, next: Next) -> Response {
    let request_id = request_id_from_headers(request.headers());
    request.extensions_mut().insert(RequestId(request_id));
    next.run(request).await
}

async fn access_log(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let method = request.method().as_str().to_owned();
    // `uri().path()` never contains the query string; that is the only path
    // value the log sink is allowed to see.
    let pathname = request.uri().path().to_owned();
    let request_id = request
        .extensions()
        .get::<RequestId>()
        .map(|id| id.0.clone())
        .unwrap_or_else(|| "unknown".to_owned());
    let started = Instant::now();

    let response = next.run(request).await;

    state.logs.record(&LogRecord::access(
        request_id,
        method,
        pathname,
        response.status().as_u16(),
        started.elapsed().as_millis() as u64,
    ));
    response
}

/// Run the gateway until shutdown. Tests never call this; they bind `:0`.
pub async fn run(config: GatewayConfig) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let bind = config.bind;
    let state = AppState::with_tracing(config);
    let listener = TcpListener::bind(bind).await?;
    tracing::info!(target: "waw_gateway", bind = %bind, "gateway listening");
    axum::serve(listener, build_router(state))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut stream) => {
                stream.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
