//! The embedded browser: one native child webview shared by the standard-mode
//! side pane and the focus-mode stage.
//!
//! The webview is a real browser engine, not an iframe:
//!
//! * Windows — WebView2 (Chromium/Blink). It gets its own profile directory and
//!   a loopback CDP endpoint, so the page is a genuine Chromium view that a
//!   tool can inspect and drive over the DevTools protocol. The profile is
//!   separate from the shell's, so site cookies never mix with the app's.
//! * Linux / macOS — the system WebKit view (WebKitGTK / WKWebView). No CDP
//!   endpoint there; the page is still a real engine, not a frame.
//!
//! The view is created lazily (the first address the user opens), then lives
//! for the whole app: hiding it keeps history and login state. Moving between
//! the side pane and the stage is hide → set_bounds → show, not a reload.
//!
//! Security: navigation is restricted to http/https/about:blank, every new
//! window is denied (the URL is handed to the frontend, which reuses this
//! view), permissions are denied, downloads land only in the system Downloads
//! folder with a sanitized basename, and the child webview has no ACL
//! capability — a remote page cannot invoke app commands.

use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU16, Ordering};

use serde::Serialize;
use tauri::{
    Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Window,
    webview::{
        DownloadEvent, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder,
    },
};
#[cfg(not(target_os = "linux"))]
use tauri::{Position, Rect, Size};

#[cfg(target_os = "linux")]
use crate::browser_linux::{self, OverlayBounds};

/// The child webview's label. One instance per app, shared by both placements.
pub const BROWSER_LABEL: &str = "waw-browser";

#[derive(Default)]
pub struct BrowserState {
    /// Serializes lazy creation: two panes mounting at once must not both call
    /// `add_child` (the second would fail with a duplicate window label).
    create_lock: Mutex<()>,
    /// Loopback CDP port of the WebView2 child (0 = none / non-Windows).
    cdp_port: AtomicU16,
    /// Latest viewport rectangle for the Linux `gtk::Overlay` child positioner.
    #[cfg(target_os = "linux")]
    overlay_bounds: Arc<Mutex<OverlayBounds>>,
}

/// Prepare the main window container for child browser placement.
/// On Linux, wraps the main shell webview in a `gtk::Overlay` before first show
/// so the embedded browser can float over the exact viewport rect on both
/// Wayland and X11. No-op on Windows / macOS.
pub fn setup_main_window(app: &tauri::AppHandle) {
    #[cfg(target_os = "linux")]
    {
        if let Some(main_webview) = app.get_webview("main") {
            let state = app.state::<BrowserState>();
            browser_linux::install_overlay(&main_webview, state.overlay_bounds.clone());
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserInfo {
    url: String,
    cdp_port: u16,
    created: bool,
}

#[cfg(not(target_os = "linux"))]
fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
    Rect {
        position: Position::Logical(LogicalPosition::new(x, y)),
        size: Size::Logical(LogicalSize::new(width.max(1.0), height.max(1.0))),
    }
}

/// The schemes the embedded view may load. Anything else (`file:`, `data:`,
/// `javascript:`, custom schemes, the app's own origins) is refused: the
/// child is a browser, not a second copy of the shell.
fn is_allowed_url(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => !matches!(
            url.host_str(),
            Some("ipc.localhost") | Some("tauri.localhost") | Some("asset.localhost")
        ),
        "about" => url.path() == "blank",
        _ => false,
    }
}

/// Turn a typed address into a URL. The frontend already turns search words
/// into a search URL; this is the last line that keeps a bad scheme out.
fn normalize_input(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入网址".into());
    }
    let candidate = if trimmed.contains("://") || trimmed.starts_with("about:") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&candidate).map_err(|err| format!("网址无效：{err}"))?;
    if !is_allowed_url(&url) {
        return Err("只允许 http / https 地址".into());
    }
    Ok(url)
}

/// SEC-095: exposing a loopback CDP endpoint lets any local process (and any
/// page that can reach loopback) drive the embedded browser. It stays off
/// unless the operator explicitly opts in for debugging with `WAW_BROWSER_CDP=1`.
#[cfg_attr(not(windows), allow(dead_code))]
fn browser_cdp_enabled(value: Option<&str>) -> bool {
    matches!(value.map(str::trim), Some("1"))
}

/// Chromium args for the child view. The CDP flag is only ever added with a
/// non-zero port; `0` means no DevTools listener is created at all.
#[cfg_attr(not(windows), allow(dead_code))]
fn browser_args(cdp_port: u16) -> String {
    let base = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
    if cdp_port == 0 {
        base.to_string()
    } else {
        format!("{base} --remote-debugging-port={cdp_port}")
    }
}

#[cfg(windows)]
fn free_port() -> u16 {
    std::net::TcpListener::bind(("127.0.0.1", 0))
        .ok()
        .and_then(|listener| listener.local_addr().ok())
        .map(|addr| addr.port())
        .unwrap_or(0)
}

fn resolve_download_dir() -> Option<PathBuf> {
    dirs::download_dir().or_else(|| dirs::home_dir().map(|home| home.join("Downloads")))
}

fn sanitize_filename(url: &Url) -> String {
    let raw = url
        .path_segments()
        .and_then(|segments| segments.filter(|part| !part.is_empty()).next_back())
        .unwrap_or("");
    let base = Path::new(raw)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let clean: String = base
        .chars()
        .filter(|ch| !ch.is_control() && *ch != '/' && *ch != '\\')
        .collect();
    if clean.is_empty() || clean == "." || clean == ".." {
        "download".to_string()
    } else {
        clean
    }
}

fn unique_download_path(dir: &Path, url: &Url) -> PathBuf {
    let name = sanitize_filename(url);
    let first = dir.join(&name);
    if !first.exists() {
        return first;
    }
    let path = Path::new(&name);
    let stem = path
        .file_stem()
        .and_then(|part| part.to_str())
        .unwrap_or("download");
    let ext = path.extension().and_then(|part| part.to_str());
    for index in 1..1000 {
        let file = match ext {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = dir.join(file);
        if !candidate.exists() {
            return candidate;
        }
    }
    first
}

fn emit_state(app: &tauri::AppHandle, kind: &str, url: &str) {
    let _ = app.emit(
        "browser:state",
        serde_json::json!({ "kind": kind, "url": url }),
    );
}

fn create_webview(
    app: &tauri::AppHandle,
    window: &Window,
    url: Url,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(Webview, u16), String> {
    let mut builder = WebviewBuilder::new(BROWSER_LABEL, WebviewUrl::External(url))
        .devtools(cfg!(debug_assertions))
        .on_navigation(|target| is_allowed_url(target))
        .on_new_window({
            let app = app.clone();
            move |target, _features| {
                // Keep one view: a target=_blank link loads here. A popup that wants
                // `about:blank` and then writes into it (some OAuth flows) would blank
                // the current page, so it is simply denied.
                if target.scheme() != "about" && is_allowed_url(&target) {
                    emit_state(&app, "new-window", target.as_str());
                }
                NewWindowResponse::Deny
            }
        })
        .on_permission_request(|_webview, _kind| PermissionResponse::Deny)
        .on_page_load({
            let app = app.clone();
            move |_webview, payload| {
                let kind = match payload.event() {
                    PageLoadEvent::Started => "loading",
                    PageLoadEvent::Finished => "loaded",
                };
                emit_state(&app, kind, payload.url().as_str());
            }
        })
        .on_document_title_changed({
            let app = app.clone();
            move |_webview, title| {
                let _ = app.emit("browser:title", title);
            }
        })
        .on_download({
            let app = app.clone();
            move |_webview, event| match event {
                DownloadEvent::Requested { url, destination } => {
                    if let Some(dir) = resolve_download_dir() {
                        let _ = std::fs::create_dir_all(&dir);
                        *destination = unique_download_path(&dir, &url);
                    }
                    let _ = app.emit("browser:download", url.to_string());
                    true
                }
                DownloadEvent::Finished { url, path, success } => {
                    let _ = app.emit(
                        "browser:download-finished",
                        serde_json::json!({
                          "url": url.to_string(),
                          "path": path.map(|path| path.to_string_lossy().to_string()),
                          "success": success,
                        }),
                    );
                    true
                }
                _ => true,
            }
        });

    // Keep site cookies, cache, storage and (on WebKitGTK) download handlers
    // isolated from the main shell webview on every desktop platform.
    let app_data_dir = app.path().app_data_dir().ok();
    if let Some(dir) = &app_data_dir {
        let profile = dir.join("browser-profile");
        let _ = std::fs::create_dir_all(&profile);
        builder = builder.data_directory(profile);
    }

    #[cfg(windows)]
    let cdp_port = {
        let cdp_requested = browser_cdp_enabled(std::env::var("WAW_BROWSER_CDP").ok().as_deref());
        let port = if cdp_requested { free_port() } else { 0 };
        // A separate profile (above) is required for different browser arguments;
        // it also keeps the CDP target list to this browser view, never the shell.
        builder = builder
            // No `--remote-allow-origins=*`: that disables Chromium's Origin
            // allowlist and lets any web page reach this loopback DevTools socket.
            // The desktop agent is not a browser origin and sends no Origin header,
            // so it does not need the wildcard.
            .additional_browser_args(&browser_args(port));
        if let Some(dir) = &app_data_dir {
            let cdp_file = dir.join("browser-cdp.json");
            if port != 0 {
                // The desktop agent can attach to this loopback endpoint; loopback only,
                // random port. Written next to the app's own state, not in the repo.
                let _ = std::fs::write(cdp_file, format!("{{\"port\":{port}}}"));
            } else {
                // Drop a stale endpoint advertisement from an earlier opted-in run.
                let _ = std::fs::remove_file(cdp_file);
            }
        }
        port
    };
    #[cfg(not(windows))]
    let cdp_port = 0u16;

    let webview = window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        )
        .map_err(|err| format!("无法创建浏览器视图：{err}"))?;
    Ok((webview, cdp_port))
}

fn open_blocking(
    app: tauri::AppHandle,
    input: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<BrowserInfo, String> {
    let url = normalize_input(&input)?;
    let state = app.state::<BrowserState>();
    let _guard = state
        .create_lock
        .lock()
        .map_err(|_| "浏览器创建锁已损坏".to_string())?;

    // A page reload (Ctrl+R) keeps the native child alive while TS state resets.
    // Reopening must navigate the existing view, not add a second one.
    if let Some(webview) = app.get_webview(BROWSER_LABEL) {
        #[cfg(target_os = "linux")]
        {
            browser_linux::set_bounds(
                &webview,
                &state.overlay_bounds,
                OverlayBounds {
                    x,
                    y,
                    width,
                    height,
                },
            )?;
            webview.navigate(url).map_err(|err| err.to_string())?;
            browser_linux::set_visible(&webview, true)?;
        }
        #[cfg(not(target_os = "linux"))]
        {
            webview
                .set_bounds(rect(x, y, width, height))
                .map_err(|err| err.to_string())?;
            webview.navigate(url).map_err(|err| err.to_string())?;
            webview.show().map_err(|err| err.to_string())?;
        }
        let port = state.cdp_port.load(Ordering::Relaxed);
        return Ok(BrowserInfo {
            url: webview.url().map(|url| url.to_string()).unwrap_or_default(),
            cdp_port: port,
            created: false,
        });
    }

    let window = app
        .get_window("main")
        .ok_or_else(|| "找不到主窗口".to_string())?;
    let (webview, port) = create_webview(&app, &window, url, x, y, width, height)?;
    state.cdp_port.store(port, Ordering::Relaxed);
    #[cfg(target_os = "linux")]
    browser_linux::attach_child(
        &webview,
        &state.overlay_bounds,
        OverlayBounds {
            x,
            y,
            width,
            height,
        },
    )?;
    #[cfg(not(target_os = "linux"))]
    webview.show().map_err(|err| err.to_string())?;
    Ok(BrowserInfo {
        url: webview.url().map(|url| url.to_string()).unwrap_or_default(),
        cdp_port: port,
        created: true,
    })
}

/// Create the browser view at `rect`, or move and navigate the existing one.
/// Async + off the main thread: creating a WebView2 child from a synchronous
/// command deadlocks on Windows.
#[tauri::command]
pub async fn browser_open(
    app: tauri::AppHandle,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<BrowserInfo, String> {
    tauri::async_runtime::spawn_blocking(move || open_blocking(app, url, x, y, width, height))
        .await
        .map_err(|err| format!("浏览器任务失败：{err}"))?
}

#[tauri::command]
pub fn browser_bounds(
    app: tauri::AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if let Some(webview) = app.get_webview(BROWSER_LABEL) {
        #[cfg(target_os = "linux")]
        {
            let state = app.state::<BrowserState>();
            browser_linux::set_bounds(
                &webview,
                &state.overlay_bounds,
                OverlayBounds {
                    x,
                    y,
                    width,
                    height,
                },
            )?;
        }
        #[cfg(not(target_os = "linux"))]
        webview
            .set_bounds(rect(x, y, width, height))
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_info(app: tauri::AppHandle) -> BrowserInfo {
    let state = app.state::<BrowserState>();
    let port = state.cdp_port.load(Ordering::Relaxed);
    match app.get_webview(BROWSER_LABEL) {
        Some(webview) => BrowserInfo {
            url: webview.url().map(|url| url.to_string()).unwrap_or_default(),
            cdp_port: port,
            created: true,
        },
        None => BrowserInfo {
            url: String::new(),
            cdp_port: port,
            created: false,
        },
    }
}

#[tauri::command]
pub fn browser_navigate(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let target = normalize_input(&url)?;
    let webview = app
        .get_webview(BROWSER_LABEL)
        .ok_or_else(|| "浏览器尚未创建".to_string())?;
    webview.navigate(target).map_err(|err| err.to_string())?;
    // Visibility belongs to the TS occlusion effect: a navigation can arrive
    // from a page's window.open while a dialog is up, and show() here would
    // paint the native child over that overlay until occlusion flips.
    Ok(())
}

/// On Linux, WebKitGTK provides native back/forward/stop/reload calls that work
/// even on failed or stalled loads. On Windows/macOS, back/forward/stop have no
/// Tauri API and fall back to page history calls.
#[tauri::command]
pub fn browser_action(app: tauri::AppHandle, action: String) -> Result<(), String> {
    let webview = app
        .get_webview(BROWSER_LABEL)
        .ok_or_else(|| "浏览器尚未创建".to_string())?;
    #[cfg(target_os = "linux")]
    {
        browser_linux::native_action(&webview, &action)
    }
    #[cfg(not(target_os = "linux"))]
    match action.as_str() {
        "back" => webview
            .eval("history.back()")
            .map_err(|err| err.to_string()),
        "forward" => webview
            .eval("history.forward()")
            .map_err(|err| err.to_string()),
        "stop" => webview.eval("window.stop()").map_err(|err| err.to_string()),
        "reload" => webview.reload().map_err(|err| err.to_string()),
        other => Err(format!("未知的浏览器动作：{other}")),
    }
}

#[tauri::command]
pub fn browser_show(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview(BROWSER_LABEL) {
        #[cfg(target_os = "linux")]
        browser_linux::set_visible(&webview, true)?;
        #[cfg(not(target_os = "linux"))]
        webview.show().map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_hide(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview(BROWSER_LABEL) {
        #[cfg(target_os = "linux")]
        browser_linux::set_visible(&webview, false)?;
        #[cfg(not(target_os = "linux"))]
        webview.hide().map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_close(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(webview) = app.get_webview(BROWSER_LABEL) {
        #[cfg(target_os = "linux")]
        let _ = browser_linux::set_visible(&webview, false);
        webview.close().map_err(|err| err.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_devtools(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        let webview = app
            .get_webview(BROWSER_LABEL)
            .ok_or_else(|| "浏览器尚未创建".to_string())?;
        webview.open_devtools();
        return Ok(());
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = app;
        Err("DevTools 仅在调试构建可用".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(value: &str) -> Url {
        Url::parse(value).expect("test URL")
    }

    #[test]
    fn only_http_https_and_blank_are_allowed() {
        assert!(is_allowed_url(&url("https://example.com/a")));
        assert!(is_allowed_url(&url("http://127.0.0.1:3000/")));
        assert!(is_allowed_url(&url("about:blank")));
        assert!(!is_allowed_url(&url("file:///C:/Windows")));
        assert!(!is_allowed_url(&url("data:text/html,<h1>x</h1>")));
        assert!(!is_allowed_url(&url("javascript:alert(1)")));
        assert!(!is_allowed_url(&url("http://ipc.localhost/")));
        assert!(!is_allowed_url(&url("http://tauri.localhost/")));
        assert!(!is_allowed_url(&url("http://asset.localhost/")));
    }

    #[test]
    fn normalize_input_adds_a_scheme_and_refuses_bad_ones() {
        assert_eq!(
            normalize_input("example.com").expect("host").as_str(),
            "https://example.com/"
        );
        assert!(normalize_input("file:///etc/passwd").is_err());
        assert!(normalize_input("javascript:alert(1)").is_err());
        assert!(normalize_input(" ").is_err());
    }

    #[test]
    fn cdp_endpoint_is_opt_in_only() {
        assert!(!browser_cdp_enabled(None));
        assert!(!browser_cdp_enabled(Some("")));
        assert!(!browser_cdp_enabled(Some("0")));
        assert!(!browser_cdp_enabled(Some("true")));
        assert!(browser_cdp_enabled(Some("1")));
        assert!(browser_cdp_enabled(Some(" 1 ")));
    }

    #[test]
    fn browser_args_only_expose_cdp_for_a_nonzero_port() {
        let off = browser_args(0);
        assert!(!off.contains("remote-debugging-port"));
        assert!(!off.contains("remote-allow-origins"));
        let on = browser_args(9222);
        assert!(on.contains("--remote-debugging-port=9222"));
        assert!(!on.contains("remote-allow-origins"));
    }

    #[test]
    fn download_names_keep_only_the_basename() {
        assert_eq!(
            sanitize_filename(&url("https://host/files/report.pdf")),
            "report.pdf"
        );
        assert_eq!(sanitize_filename(&url("https://host/")), "download");
        assert_eq!(sanitize_filename(&url("https://host/..")), "download");
        assert_eq!(
            sanitize_filename(&url("https://host/%2e%2e/evil.exe")),
            "evil.exe"
        );
    }

    #[test]
    fn download_collisions_get_a_suffix() {
        let dir = std::env::temp_dir().join(format!("waw-browser-download-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let target = url("https://host/report.pdf");
        let first = unique_download_path(&dir, &target);
        assert_eq!(
            first.file_name().and_then(|name| name.to_str()),
            Some("report.pdf")
        );
        std::fs::write(&first, b"x").expect("seed file");
        let second = unique_download_path(&dir, &target);
        assert_eq!(
            second.file_name().and_then(|name| name.to_str()),
            Some("report (1).pdf")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
