//! SPA static file serving, ported from `shared/serve-web.ts`.
//!
//! Rules preserved from Node:
//! - only `GET` / `HEAD` are served
//! - `/health`, `/api`, `/agent` are backend paths and never reach here
//! - an existing file under `WEB_DIST` is served with the same MIME map
//! - a missing path that looks like an asset (`last.segment.ext`) is a 404
//! - any other missing path falls back to `index.html`
//! - when `WEB_DIST` has no `index.html`, static serving is disabled
//!
//! Path traversal is rejected instead of normalized: percent-decoded `..`,
//! backslashes, NUL, UNC prefixes and drive letters never touch the filesystem.

use std::path::{Component, Path, PathBuf};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use percent_encoding::percent_decode_str;

use crate::state::AppState;

/// Fallback handler for every path not matched by `/health`, `/api`, `/agent`.
pub async fn serve_spa(State(state): State<AppState>, request: Request) -> Response {
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return StatusCode::NOT_FOUND.into_response();
    }
    let pathname = request.uri().path();
    if is_backend_path(pathname) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some(root) = state.config.web_dist.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(relative) = safe_relative_path(pathname) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let candidate = root.join(&relative);
    if let Some(bytes) = read_file(&candidate).await {
        return file_response(&candidate, bytes, request.method() == Method::HEAD);
    }
    if looks_like_asset(pathname) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let index = root.join("index.html");
    if let Some(bytes) = read_file(&index).await {
        return file_response(&index, bytes, request.method() == Method::HEAD);
    }
    StatusCode::NOT_FOUND.into_response()
}

/// Port of `isBackendPath`.
fn is_backend_path(pathname: &str) -> bool {
    pathname == "/health"
        || pathname.starts_with("/health/")
        || pathname == "/api"
        || pathname.starts_with("/api/")
        || pathname.starts_with("/agent")
}

/// Port of `safeFileUnderRoot` minus OS-specific `resolve` behavior.
fn safe_relative_path(pathname: &str) -> Option<PathBuf> {
    let decoded = percent_decode_str(pathname).decode_utf8().ok()?;
    if decoded.contains('\\') || decoded.contains('\0') {
        return None;
    }
    if decoded.starts_with("//") {
        return None;
    }
    let without_root = decoded.trim_start_matches('/');
    if without_root.len() >= 2 && without_root.as_bytes()[1] == b':' {
        return None;
    }
    let mut relative = PathBuf::new();
    for component in Path::new(without_root).components() {
        match component {
            Component::Normal(part) => relative.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(relative)
}

/// Port of `looksLikeAsset`: the final segment carries an alphanumeric extension.
fn looks_like_asset(pathname: &str) -> bool {
    let last = pathname.rsplit('/').next().unwrap_or("");
    match last.rsplit_once('.') {
        Some((_, extension)) => {
            !extension.is_empty() && extension.chars().all(|c| c.is_ascii_alphanumeric())
        }
        None => false,
    }
}

async fn read_file(path: &Path) -> Option<Vec<u8>> {
    let metadata = tokio::fs::metadata(path).await.ok()?;
    if !metadata.is_file() {
        return None;
    }
    tokio::fs::read(path).await.ok()
}

fn file_response(path: &Path, bytes: Vec<u8>, head_only: bool) -> Response {
    let mime = mime_for(path);
    let length = bytes.len();
    let builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, length);
    let body = if head_only {
        Body::empty()
    } else {
        Body::from(bytes)
    };
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// MIME map copied from `serve-web.ts` so content types match the Node gateway.
fn mime_for(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "html" => "text/html; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "map" => "application/json",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal_forms() {
        assert!(safe_relative_path("/../etc/passwd").is_none());
        assert!(safe_relative_path("/%2e%2e/etc/passwd").is_none());
        assert!(safe_relative_path("/a/%2e%2e/b").is_none());
        assert!(safe_relative_path("/..%5cwindows").is_none());
        assert!(safe_relative_path("//server/share").is_none());
        assert!(safe_relative_path("/C:/windows").is_none());
        assert!(safe_relative_path("/a%00b").is_none());
    }

    #[test]
    fn keeps_regular_relative_paths() {
        let relative = safe_relative_path("/assets/app.js").expect("safe");
        assert_eq!(relative, PathBuf::from("assets/app.js"));
        assert_eq!(safe_relative_path("/"), Some(PathBuf::new()));
    }

    #[test]
    fn asset_detection_matches_node_regex() {
        assert!(looks_like_asset("/app.js"));
        assert!(looks_like_asset("/assets/app.2f3a.css"));
        assert!(!looks_like_asset("/sessions/abc"));
        assert!(!looks_like_asset("/trailing.asset/"));
        assert!(!looks_like_asset("/"));
    }

    #[test]
    fn mime_map_matches_node() {
        assert_eq!(
            mime_for(Path::new("index.html")),
            "text/html; charset=utf-8"
        );
        assert_eq!(
            mime_for(Path::new("app.js")),
            "application/javascript; charset=utf-8"
        );
        assert_eq!(mime_for(Path::new("font.woff2")), "font/woff2");
        assert_eq!(mime_for(Path::new("blob.bin")), "application/octet-stream");
    }

    #[test]
    fn backend_paths_are_excluded() {
        assert!(is_backend_path("/api"));
        assert!(is_backend_path("/api/sessions"));
        assert!(is_backend_path("/health"));
        assert!(is_backend_path("/health/extra"));
        assert!(is_backend_path("/agent"));
        assert!(!is_backend_path("/assets/app.js"));
    }
}
