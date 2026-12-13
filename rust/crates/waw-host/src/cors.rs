//! CORS policy for the loopback host.
//!
//! Mirrors `tui/src/host/http-io.ts`: a browser request carries `Origin`; a
//! CLI/Node client does not. Loopback pages are allowed on any port, the
//! Tauri webview origins are listed explicitly, and anything else is refused
//! with a 403 even though the host has no auth — an open page must not be able
//! to read the local transcript.
//!
//! `WAW_TUI_ALLOWED_ORIGINS` appends exact origins, comma separated.

use axum::http::header::{
    HeaderMap, HeaderValue, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, VARY,
};

/// Origins Node serves besides CLI clients and loopback pages.
pub const DEFAULT_ALLOWED_ORIGINS: [&str; 7] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://127.0.0.1:5190",
    "http://localhost:5190",
    "http://127.0.0.1:5191",
    "http://localhost:5191",
];

/// Parse the comma-separated `WAW_TUI_ALLOWED_ORIGINS` value.
pub fn parse_allowed_origins(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Whether a browser origin may talk to this host.
pub fn is_allowed_origin(origin: &str, extra: &[String]) -> bool {
    if DEFAULT_ALLOWED_ORIGINS.contains(&origin) || extra.iter().any(|item| item == origin) {
        return true;
    }
    matches!(origin_host(origin), Some("127.0.0.1" | "localhost" | "::1"))
}

/// Reflect the caller's origin; native clients get `*`.
///
/// Every response — including the refusal — carries these headers, because the
/// browser must be able to read why it was refused.
pub fn apply(headers: &mut HeaderMap, origin: Option<&str>) {
    match origin.and_then(|origin| HeaderValue::from_str(origin).ok()) {
        Some(value) => {
            headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, value);
            headers.insert(VARY, HeaderValue::from_static("Origin"));
        }
        None => {
            headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
        }
    }
    headers.insert(
        ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET,POST,OPTIONS"),
    );
    headers.insert(
        ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, Authorization"),
    );
}

/// Extract the host portion the same way `new URL(origin).hostname` does for
/// the cases this policy cares about.
fn origin_host(origin: &str) -> Option<&str> {
    let (scheme, rest) = origin.split_once("://")?;
    if scheme.is_empty() {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() {
        return None;
    }
    let host = match authority.strip_prefix('[') {
        Some(bracketed) => bracketed.split(']').next()?,
        None => authority.split(':').next()?,
    };
    (!host.is_empty()).then_some(host)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_pages_are_allowed_on_any_port() {
        assert!(is_allowed_origin("http://127.0.0.1:8123", &[]));
        assert!(is_allowed_origin("http://localhost:5173", &[]));
        assert!(is_allowed_origin("http://[::1]:9000", &[]));
        assert!(is_allowed_origin("tauri://localhost", &[]));
        assert!(is_allowed_origin("https://tauri.localhost", &[]));
    }

    #[test]
    fn remote_origins_are_refused_unless_listed() {
        assert!(!is_allowed_origin("https://evil.example", &[]));
        assert!(!is_allowed_origin("null", &[]));
        assert!(!is_allowed_origin("127.0.0.1:5190", &[]));
        let extra = parse_allowed_origins(Some(" https://waw.example , ,"));
        assert_eq!(extra, vec!["https://waw.example".to_owned()]);
        assert!(is_allowed_origin("https://waw.example", &extra));
    }

    #[test]
    fn origins_are_reflected_and_native_clients_get_a_wildcard() {
        let mut reflected = HeaderMap::new();
        apply(&mut reflected, Some("http://localhost:5190"));
        assert_eq!(
            reflected.get(ACCESS_CONTROL_ALLOW_ORIGIN).expect("origin"),
            "http://localhost:5190"
        );
        assert_eq!(reflected.get(VARY).expect("vary"), "Origin");

        let mut native = HeaderMap::new();
        apply(&mut native, None);
        assert_eq!(
            native.get(ACCESS_CONTROL_ALLOW_ORIGIN).expect("wildcard"),
            "*"
        );
        assert_eq!(
            native.get(ACCESS_CONTROL_ALLOW_METHODS).expect("methods"),
            "GET,POST,OPTIONS"
        );
    }
}
