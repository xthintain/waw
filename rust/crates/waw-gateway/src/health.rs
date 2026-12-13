//! `GET /health` — body frozen with `waw-contracts`.
//!
//! Node: `services/gateway/src/api/health.controller.ts` returns exactly
//! `{ status: "ok", requestId: <req.id>, service: "gateway" }`.

use axum::extract::Extension;
use axum::http::header;
use axum::response::{IntoResponse, Response};
use waw_contracts::HealthBody;

use crate::auth::RequestId;

/// Node's Fastify JSON reply sets `application/json; charset=utf-8`; emit the
/// same content type and field set.
pub async fn health(Extension(request_id): Extension<RequestId>) -> Response {
    let body = HealthBody::gateway(request_id.0);
    let payload = serde_json::to_vec(&body).unwrap_or_default();
    (
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        payload,
    )
        .into_response()
}
