//! APP-level JWT guard for `/api`, mirroring the Node `JwtAuthGuard`.
//!
//! `@Public()` routes (`/health`, auth bootstrap, OAuth, client-log POST)
//! bypass verification. `/agent` is intentionally not guarded here: the Node
//! WS proxy forwards `?token=` to agent-service, which validates it.

use axum::extract::{Request, State};
use axum::http::{header, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::json;

use crate::auth::{bearer_token, is_public_api_request, RequestId, VerifiedUser};
use crate::logging::{LogLevel, LogRecord};
use crate::state::AppState;

/// Axum middleware enforcing the gateway guard rules.
pub async fn require_access_token(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Response {
    if request.method() == Method::OPTIONS
        || is_public_api_request(request.method(), request.uri().path())
    {
        return next.run(request).await;
    }

    let request_id = request_id(&request);
    let pathname = request.uri().path().to_owned();

    let Some(token) = bearer_token(request.headers()).map(str::to_owned) else {
        state.logs.record(&LogRecord::event(
            LogLevel::Warn,
            "auth.guard.reject",
            Some(request_id.clone()),
            Some(pathname),
            Some("missing bearer token".to_owned()),
        ));
        return unauthorized(&request_id, "missing bearer token");
    };

    match state.verifier.verify(&token) {
        Ok(user) => {
            request.extensions_mut().insert(VerifiedUser {
                sub: user.sub,
                email: user.email,
            });
            next.run(request).await
        }
        Err(error) => {
            let message = error.message();
            state.logs.record(&LogRecord::event(
                LogLevel::Warn,
                "auth.guard.reject",
                Some(request_id.clone()),
                Some(pathname),
                Some(message.to_owned()),
            ));
            unauthorized(&request_id, message)
        }
    }
}

fn request_id(request: &Request) -> String {
    request
        .extensions()
        .get::<RequestId>()
        .map(|id| id.0.clone())
        .unwrap_or_else(|| "unknown".to_owned())
}

/// Error body shape produced by `AllExceptionsFilter` for `UnauthorizedException`.
fn unauthorized(request_id: &str, message: &str) -> Response {
    let body = json!({
        "statusCode": 401,
        "message": {
            "message": message,
            "error": "Unauthorized",
            "statusCode": 401,
        },
        "requestId": request_id,
    });
    (
        StatusCode::UNAUTHORIZED,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        body.to_string(),
    )
        .into_response()
}
