/**
 * Desktop-only preferences that must be known BEFORE the webview exists.
 *
 * `WEBKIT_DISABLE_DMABUF_RENDERER` is read by WebKitGTK when it creates the
 * rendering surface, so a localStorage setting (only available after the page
 * boots) cannot control it. Persist the choice in `~/.config/waw/desktop.json`
 * — the same file that holds `repoRoot` — and read it in `main()`.
 */
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
#[cfg(target_os = "linux")]
use std::path::Path;
#[cfg(target_os = "linux")]
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const DMABUF_DISABLE_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
const APP_OVERRIDE_ENV: &str = "WAW_WEBKIT_DMABUF";
/**
 * Set alongside `DMABUF_DISABLE_ENV` when this process is the one that turned
 * the renderer off. `app.restart()` re-execs with the inherited environment,
 * so without the sentinel a restart could not tell "the user launched with the
 * workaround" from "we chose it" — and a freshly enabled preference would
 * never take effect.
 */
#[cfg(target_os = "linux")]
const APP_SET_ENV: &str = "WAW_DMABUF_APPLIED";
/**
 * NVIDIA's EGL platform switch. WebKit #324551: GTK3 creates the window's EGL
 * surface while painting the first frame, NVIDIA turns explicit sync on for
 * that surface, and GTK then finishes the frame with a shared-memory buffer —
 * a commit without an acquire point, which the compositor rejects
 * (`wp_linux_drm_syncobj_surface_v1 ... Missing acquire timeline`, GDK
 * Error 71). Upstream lists this variable as the workaround that keeps the
 * DMA-BUF renderer and WebGL working; only explicit sync is dropped.
 */
#[cfg(target_os = "linux")]
const NVIDIA_EXPLICIT_SYNC_ENV: &str = "__NV_DISABLE_EXPLICIT_SYNC";
#[cfg(target_os = "linux")]
const LAUNCH_GUARD_FILE: &str = "graphics-guard.json";
/**
 * Remembers that this machine's WebKit build cannot drive the DMABUF renderer.
 * It lives beside the launch guard, NOT in `desktop.json`: the user asked for
 * acceleration, and silently flipping their switch back is worse than telling
 * them the renderer is unavailable.
 */
#[cfg(target_os = "linux")]
const RENDERER_STATE_FILE: &str = "graphics-state.json";
/** A launch older than this is not worth judging; treat it as stale. */
#[cfg(target_os = "linux")]
const LAUNCH_RECORD_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Why this process is not using DMABUF although it was asked to.
#[cfg(target_os = "linux")]
static FALLBACK_REASON: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphicsPrefs {
  /**
   * This platform has the renderer the switch controls (WebKitGTK's DMABUF
   * path). False on Windows, where the setting cannot do anything — the UI
   * hides the row instead of persisting a value nothing reads.
   */
  pub supported: bool,
  /// Stored preference: true = keep WebKit's DMABUF renderer enabled.
  pub webkit_dmabuf: bool,
  /// True when the current process actually has DMABUF enabled.
  pub dmabuf_active: bool,
  /// `WAW_WEBKIT_DMABUF` when set; it wins over the stored preference.
  pub env_override: Option<String>,
  /// The stored value differs from what this process booted with.
  pub restart_required: bool,
  /// Set when the preference is on but this launch had to use the compat path.
  pub fallback: Option<String>,
}

/**
 * The config dir the tests point at a temp tree.
 *
 * They used to set `XDG_CONFIG_HOME`, which `dirs::config_dir()` honours on
 * Linux and ignores on Windows — the same test then rewrote the user's real
 * `%APPDATA%\waw\desktop.json` and asserted against a file nobody read. An
 * explicit seam says what the test meant and behaves the same on every OS.
 */
static CONFIG_DIR_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

fn config_path() -> Option<PathBuf> {
  if let Some(dir) = CONFIG_DIR_OVERRIDE
    .lock()
    .ok()
    .and_then(|slot| slot.clone())
  {
    return Some(dir.join("waw/desktop.json"));
  }
  dirs::config_dir().map(|dir| dir.join("waw/desktop.json"))
}

fn read_config() -> serde_json::Map<String, serde_json::Value> {
  let Some(path) = config_path() else {
    return serde_json::Map::new();
  };
  let Ok(raw) = fs::read_to_string(path) else {
    return serde_json::Map::new();
  };
  match serde_json::from_str::<serde_json::Value>(&raw) {
    Ok(serde_json::Value::Object(map)) => map,
    _ => serde_json::Map::new(),
  }
}

fn truthy(value: &str) -> bool {
  matches!(
    value.trim().to_ascii_lowercase().as_str(),
    "1" | "true" | "yes" | "on"
  )
}

fn env_override() -> Option<String> {
  std::env::var(APP_OVERRIDE_ENV).ok()
}

/// The preference that should apply to the NEXT process.
pub fn desired_dmabuf() -> bool {
  if let Some(raw) = env_override() {
    return truthy(&raw);
  }
  read_config()
    .get("webkitDmabuf")
    .and_then(serde_json::Value::as_bool)
    .unwrap_or(false)
}

/// True when THIS process booted with WebKit's DMABUF renderer available.
pub fn dmabuf_active() -> bool {
  std::env::var_os(DMABUF_DISABLE_ENV).is_none()
}

/**
 * Proprietary NVIDIA driver on a Wayland session.
 *
 * WebKitGTK-only policy, like everything else in this Linux block: on Windows
 * there is no `/proc/driver/nvidia` and no Wayland, and the Windows build must
 * not carry code it can never run.
 */
#[cfg(target_os = "linux")]
fn nvidia_wayland() -> bool {
  std::env::var_os("WAYLAND_DISPLAY").is_some()
    && (Path::new("/proc/driver/nvidia/version").is_file()
      || std::env::var("__GLX_VENDOR_LIBRARY_NAME")
        .map(|name| name.eq_ignore_ascii_case("nvidia"))
        .unwrap_or(false))
}

/**
 * Keep the DMA-BUF renderer usable on NVIDIA Wayland by dropping explicit
 * sync. Must run before GTK/EGL initialise, like the DMABUF choice itself.
 */
#[cfg(target_os = "linux")]
fn tame_nvidia_explicit_sync() {
  if std::env::var_os(NVIDIA_EXPLICIT_SYNC_ENV).is_some() || !nvidia_wayland() {
    return;
  }
  // Safety: only called from main() before GTK starts any thread.
  unsafe { std::env::set_var(NVIDIA_EXPLICIT_SYNC_ENV, "1") };
  eprintln!(
    "[graphics] NVIDIA on Wayland: explicit sync disabled \
     (WebKit #324551 workaround; DMA-BUF stays on)"
  );
}

/** Turn the renderer off for this process, remembering that we chose it. */
#[cfg(target_os = "linux")]
fn disable_dmabuf() {
  // Safety: only called from main() before GTK/Tauri start any thread.
  unsafe {
    std::env::set_var(DMABUF_DISABLE_ENV, "1");
    std::env::set_var(APP_SET_ENV, "1");
  }
}

/**
 * Undo our own workaround before a restart, so the next process is judged by
 * the stored preference instead of inheriting this one's choice. A value the
 * user set explicitly has no sentinel and is left alone.
 */
#[cfg(target_os = "linux")]
pub fn release_graphics_env() {
  if std::env::var_os(APP_SET_ENV).is_none() {
    return;
  }
  // Safety: restart happens from the command handler, not mid-startup.
  unsafe {
    std::env::remove_var(DMABUF_DISABLE_ENV);
    std::env::remove_var(APP_SET_ENV);
  }
}

/** What the launch before this one left behind. */
#[derive(Debug, PartialEq, Eq)]
#[cfg(target_os = "linux")]
enum LaunchVerdict {
  /** No usable record: this is the first launch, or the last one was old. */
  Fresh,
  /** Another process owns the guard file — a second launch of the same app. */
  Running,
  /** The previous process died inside the crash window. */
  Crashed,
}

#[derive(Deserialize, Serialize)]
#[cfg(target_os = "linux")]
struct LaunchRecord {
  pid: u32,
  #[serde(rename = "startedAt")]
  started_at: u128,
  /**
   * Set once the webview has been up long enough to be considered working.
   * Without it a dead process is assumed to have died during startup — the
   * exact failure the DMABUF renderer causes — however long the user took to
   * launch again.
   */
  #[serde(default)]
  confirmed: bool,
}

/**
 * The state dir the guard tests point at a temp tree (same reason as
 * `CONFIG_DIR_OVERRIDE` below): `set_webkit_dmabuf(true)` calls
 * `clear_renderer_state()`, so without this seam the prefs test deletes the
 * running user's real `graphics-state.json` on Linux.
 */
#[cfg(target_os = "linux")]
static STATE_DIR_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

#[cfg(target_os = "linux")]
fn state_dir() -> Option<PathBuf> {
  if let Some(dir) = STATE_DIR_OVERRIDE
    .lock()
    .ok()
    .and_then(|slot| slot.clone())
  {
    return Some(dir.join("waw"));
  }
  dirs::state_dir()
    .or_else(dirs::data_local_dir)
    .map(|dir| dir.join("waw"))
}

#[cfg(target_os = "linux")]
fn launch_guard_path() -> Option<PathBuf> {
  state_dir().map(|dir| dir.join(LAUNCH_GUARD_FILE))
}

#[cfg(target_os = "linux")]
fn renderer_state_path() -> Option<PathBuf> {
  state_dir().map(|dir| dir.join(RENDERER_STATE_FILE))
}

#[derive(Deserialize, Serialize)]
#[cfg(target_os = "linux")]
struct RendererState {
  #[serde(default)]
  broken: bool,
  /// The WebKit build that failed. A different build gets a fresh attempt, so
  /// upgrading WebKit re-enables the fast path without touching the setting.
  #[serde(default)]
  webkit: String,
}

#[cfg(target_os = "linux")]
fn webkit_version() -> String {
  // Safety: the version getters only report the library version that is
  // already linked into this process; they touch no shared state.
  let (major, minor, micro) = unsafe {
    (
      webkit2gtk::ffi::webkit_get_major_version(),
      webkit2gtk::ffi::webkit_get_minor_version(),
      webkit2gtk::ffi::webkit_get_micro_version(),
    )
  };
  format!("{major}.{minor}.{micro}")
}

#[cfg(target_os = "linux")]
fn renderer_unusable_at(path: &Path, webkit: &str) -> bool {
  let Ok(raw) = fs::read_to_string(path) else {
    return false;
  };
  let Ok(state) = serde_json::from_str::<RendererState>(&raw) else {
    return false;
  };
  state.broken && state.webkit == webkit
}

/// The renderer crashed this WebKit build on this machine: never try it again
/// here until the build changes or the user re-enables it by hand.
#[cfg(target_os = "linux")]
fn remember_broken_renderer() {
  let Some(path) = renderer_state_path() else {
    return;
  };
  if let Some(dir) = path.parent() {
    let _ = fs::create_dir_all(dir);
  }
  let state = RendererState {
    broken: true,
    webkit: webkit_version(),
  };
  if let Ok(body) = serde_json::to_string(&state) {
    let _ = fs::write(path, body);
  }
}

#[cfg(target_os = "linux")]
fn clear_renderer_state() {
  if let Some(path) = renderer_state_path() {
    let _ = fs::remove_file(path);
  }
}

/** No renderer state file exists off Linux, so there is nothing to forget. */
#[cfg(not(target_os = "linux"))]
fn clear_renderer_state() {}

#[cfg(target_os = "linux")]
fn note_fallback(reason: String) {
  if let Ok(mut slot) = FALLBACK_REASON.lock() {
    *slot = Some(reason);
  }
}

/// Why this launch did not use DMABUF although it was asked to, if it did not.
#[cfg(target_os = "linux")]
pub fn fallback_reason() -> Option<String> {
  FALLBACK_REASON.lock().ok().and_then(|slot| slot.clone())
}

/// There is no DMABUF renderer to fall back from off Linux.
#[cfg(not(target_os = "linux"))]
pub fn fallback_reason() -> Option<String> {
  None
}

#[cfg(target_os = "linux")]
fn now_millis() -> u128 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|elapsed| elapsed.as_millis())
    .unwrap_or(0)
}

#[cfg(target_os = "linux")]
fn pid_alive(pid: u32) -> bool {
  // Safety: signal 0 only performs the existence/permission check.
  unsafe { libc::kill(pid as i32, 0) == 0 }
}

#[cfg(target_os = "linux")]
fn read_launch_record(path: &Path) -> Option<LaunchRecord> {
  let raw = fs::read_to_string(path).ok()?;
  serde_json::from_str(&raw).ok()
}

/**
 * Decide what the previous process did, and clean the record up when it is
 * ours to judge. A file owned by a live pid is left untouched: a second launch
 * of the app must not read the running instance's marker as a crash.
 *
 * The dead process is judged by `confirmed`, not by how recently it started:
 * the user may relaunch a minute or an hour later, and the DMABUF crash still
 * means the same thing.
 */
#[cfg(target_os = "linux")]
fn launch_verdict_at(path: &Path) -> LaunchVerdict {
  let Some(record) = read_launch_record(path) else {
    return LaunchVerdict::Fresh;
  };
  if record.pid != std::process::id() && pid_alive(record.pid) {
    return LaunchVerdict::Running;
  }
  let _ = fs::remove_file(path);
  let now = now_millis();
  let stale = record.started_at > now
    || now - record.started_at > LAUNCH_RECORD_MAX_AGE.as_millis();
  if record.confirmed || stale {
    LaunchVerdict::Fresh
  } else {
    LaunchVerdict::Crashed
  }
}

/** Leave a record that this process is starting with DMABUF on. */
#[cfg(target_os = "linux")]
fn mark_launch_started() {
  let Some(path) = launch_guard_path() else {
    return;
  };
  if let Some(dir) = path.parent() {
    let _ = fs::create_dir_all(dir);
  }
  let record = LaunchRecord {
    pid: std::process::id(),
    started_at: now_millis(),
    confirmed: false,
  };
  if let Ok(body) = serde_json::to_string(&record) {
    let _ = fs::write(path, body);
  }
}

/**
 * Mark this launch as working, once the webview has been up for a while.
 * Called from a delayed thread in `run()`.
 */
#[cfg(target_os = "linux")]
pub fn confirm_launch() {
  let Some(path) = launch_guard_path() else {
    return;
  };
  let Some(mut record) = read_launch_record(&path) else {
    return;
  };
  if record.pid != std::process::id() || record.confirmed {
    return;
  }
  record.confirmed = true;
  if let Ok(body) = serde_json::to_string(&record) {
    let _ = fs::write(path, body);
  }
}

/**
 * Drop the launch record on a clean shutdown, so the next start is trusted.
 * Only removes the file when this process wrote it.
 */
#[cfg(target_os = "linux")]
pub fn note_clean_exit() {
  let Some(path) = launch_guard_path() else {
    return;
  };
  if read_launch_record(&path).is_some_and(|record| record.pid == std::process::id()) {
    let _ = fs::remove_file(path);
  }
}

/**
 * Off Linux there is no launch guard to keep: the file exists only to tell a
 * DMABUF crash from a clean exit, and that renderer does not exist here.
 */
#[cfg(not(target_os = "linux"))]
pub fn confirm_launch() {}

#[cfg(not(target_os = "linux"))]
pub fn note_clean_exit() {}

/**
 * Apply the DMABUF choice before Tauri creates the webview.
 *
 * An explicit `WEBKIT_DISABLE_DMABUF_RENDERER` in the environment always wins:
 * a user who launched with the workaround must not get it silently removed.
 */
#[cfg(target_os = "linux")]
pub fn apply_graphics_env() {
  if std::env::var_os(DMABUF_DISABLE_ENV).is_some() {
    eprintln!("[graphics] DMABUF disabled by explicit WEBKIT_DISABLE_DMABUF_RENDERER");
    return;
  }
  if !desired_dmabuf() {
    disable_dmabuf();
    eprintln!(
      "[graphics] DMABUF disabled (stored preference off{})",
      if env_override().is_some() { ", env override" } else { "" }
    );
    return;
  }
  // DMABUF is requested. This WebKit build may not be able to drive it: on
  // NVIDIA Wayland it commits a buffer without an acquire point and the
  // compositor answers `wp_linux_drm_syncobj_surface_v1 ... Missing acquire
  // timeline`, which aborts GDK. A launch that died unconfirmed is that crash.
  // Use the compat renderer from then on for this build, but leave the user's
  // switch exactly as they set it.
  let webkit = webkit_version();
  let known_broken = renderer_state_path()
    .map(|path| renderer_unusable_at(&path, &webkit))
    .unwrap_or(false);
  if known_broken {
    disable_dmabuf();
    note_fallback(format!(
      "本机 WebKit {webkit} 的 DMABUF 渲染器会导致启动崩溃，已自动改用兼容渲染（设置保持不变）；升级 WebKit 或重新开关本项会再尝试一次"
    ));
    eprintln!(
      "[graphics] DMABUF requested, but WebKit {webkit} is known to crash with it here; \
       using the compat renderer"
    );
    return;
  }
  let verdict = launch_guard_path()
    .map(|path| launch_verdict_at(&path))
    .unwrap_or(LaunchVerdict::Fresh);
  match verdict {
    LaunchVerdict::Crashed => {
      remember_broken_renderer();
      disable_dmabuf();
      note_fallback(
        "上次以 DMABUF 启动时崩溃，已自动改用兼容渲染（设置保持不变）；升级 WebKit 或重新开关本项会再尝试一次"
          .to_string(),
      );
      eprintln!(
        "[graphics] previous launch crashed with DMABUF; remembered for WebKit {webkit}, \
         using the compat renderer (preference left as set)"
      );
    }
    LaunchVerdict::Running => {
      tame_nvidia_explicit_sync();
      eprintln!("[graphics] another instance owns the graphics guard; DMABUF stays on");
    }
    LaunchVerdict::Fresh => {
      tame_nvidia_explicit_sync();
      mark_launch_started();
      eprintln!("[graphics] DMABUF enabled (faster WebKitGTK path)");
    }
  }
}

pub fn snapshot() -> GraphicsPrefs {
  let desired = desired_dmabuf();
  // "Needs a restart" only when a stored choice differs from what this process
  // booted with. With nothing stored there is nothing to apply: flagging a
  // restart here made the row claim "已保存；重启后生效" on a fresh install.
  let stored = read_config()
    .get("webkitDmabuf")
    .and_then(serde_json::Value::as_bool);
  let fallback = fallback_reason();
  GraphicsPrefs {
    supported: cfg!(target_os = "linux"),
    webkit_dmabuf: desired,
    dmabuf_active: dmabuf_active(),
    env_override: env_override(),
    // A fallback already explains why the setting is not in effect; asking for
    // a restart on top of it would claim a restart can fix it.
    restart_required: fallback.is_none() && stored.is_some() && stored != Some(dmabuf_active()),
    fallback,
  }
}

pub fn set_webkit_dmabuf(enabled: bool) -> Result<GraphicsPrefs, String> {
  let Some(path) = config_path() else {
    return Err("无法定位用户配置目录".to_string());
  };
  // Turning it on is the retry: forget the recorded failure so the next launch
  // tries the renderer again (useful after a WebKit or driver update).
  if enabled {
    clear_renderer_state();
  }
  if let Some(dir) = path.parent() {
    fs::create_dir_all(dir).map_err(|err| format!("创建配置目录失败: {err}"))?;
  }
  let mut map = read_config();
  map.insert("webkitDmabuf".to_string(), serde_json::Value::Bool(enabled));
  let body = serde_json::to_string_pretty(&serde_json::Value::Object(map))
    .map_err(|err| format!("序列化配置失败: {err}"))?;
  fs::write(&path, format!("{body}\n")).map_err(|err| format!("写入配置失败: {err}"))?;
  Ok(snapshot())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[cfg(target_os = "linux")]
  fn guard_tmp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
      "waw-graphics-guard-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir.join(LAUNCH_GUARD_FILE)
  }

  #[cfg(target_os = "linux")]
  fn write_record(path: &Path, pid: u32, started_at: u128, confirmed: bool) {
    let record = LaunchRecord {
      pid,
      started_at,
      confirmed,
    };
    fs::write(path, serde_json::to_string(&record).unwrap()).unwrap();
  }

  /// A pid that cannot exist, so liveness checks read "the process is gone".
  #[cfg(target_os = "linux")]
  fn dead_pid() -> u32 {
    let mut pid = 4_000_000u32;
    while pid_alive(pid) {
      pid += 1;
    }
    pid
  }

  #[test]
  #[cfg(target_os = "linux")]
  fn an_unconfirmed_launch_that_died_is_a_crash() {
    let path = guard_tmp("unconfirmed");
    write_record(&path, dead_pid(), now_millis().saturating_sub(500), false);
    assert_eq!(launch_verdict_at(&path), LaunchVerdict::Crashed);
    assert!(!path.exists(), "the record is consumed");
  }

  #[test]
  #[cfg(target_os = "linux")]
  fn a_crash_is_still_recognised_after_a_long_relaunch_delay() {
    let path = guard_tmp("delay");
    // Ten minutes later — the user relaunched when they felt like it.
    write_record(&path, dead_pid(), now_millis().saturating_sub(600_000), false);
    assert_eq!(launch_verdict_at(&path), LaunchVerdict::Crashed);
  }

  #[test]
  #[cfg(target_os = "linux")]
  fn a_confirmed_launch_that_died_is_not_a_crash() {
    let path = guard_tmp("confirmed");
    write_record(&path, dead_pid(), now_millis().saturating_sub(60_000), true);
    assert_eq!(launch_verdict_at(&path), LaunchVerdict::Fresh);
    assert!(!path.exists());
  }

  #[test]
  #[cfg(target_os = "linux")]
  fn a_live_record_belongs_to_the_running_instance() {
    #[cfg(unix)]
    {
      // A real process that is not this one: the guard must leave its record be.
      let mut other = std::process::Command::new("sleep")
        .arg("30")
        .spawn()
        .unwrap();
      let path = guard_tmp("running");
      write_record(&path, other.id(), now_millis(), false);
      assert_eq!(launch_verdict_at(&path), LaunchVerdict::Running);
      assert!(path.exists(), "a running instance keeps its record");
      let _ = other.kill();
      let _ = other.wait();
    }
  }

  #[test]
  #[cfg(target_os = "linux")]
  fn a_renderer_failure_only_counts_for_the_same_webkit_build() {
    let path = guard_tmp("renderer");
    fs::write(&path, r#"{"broken":true,"webkit":"2.54.1"}"#).unwrap();
    assert!(renderer_unusable_at(&path, "2.54.1"));
    assert!(
      !renderer_unusable_at(&path, "2.56.0"),
      "a new WebKit build gets a fresh attempt"
    );
    fs::write(&path, r#"{"broken":false,"webkit":"2.54.1"}"#).unwrap();
    assert!(!renderer_unusable_at(&path, "2.54.1"));
  }

  #[test]
  fn persists_choice_and_preserves_other_keys() {
    let root = std::env::temp_dir().join(format!("waw-graphics-prefs-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let waw = root.join("waw");
    fs::create_dir_all(&waw).unwrap();
    fs::write(
      waw.join("desktop.json"),
      r#"{"repoRoot":"/tmp/repo","other":1}"#,
    )
    .unwrap();

    // This test is the only one touching the config/state seams or the process
    // env, and all three are process-wide. The state dir is included because
    // `set_webkit_dmabuf(true)` clears `graphics-state.json` on Linux.
    *CONFIG_DIR_OVERRIDE.lock().unwrap() = Some(root.clone());
    #[cfg(target_os = "linux")]
    {
      *STATE_DIR_OVERRIDE.lock().unwrap() = Some(root.clone());
    }
    // Safety: the only test that touches these variables.
    unsafe {
      std::env::remove_var(APP_OVERRIDE_ENV);
      std::env::remove_var(DMABUF_DISABLE_ENV);
    }

    let on = set_webkit_dmabuf(true).unwrap();
    assert!(on.webkit_dmabuf);
    let saved: serde_json::Value =
      serde_json::from_str(&fs::read_to_string(waw.join("desktop.json")).unwrap()).unwrap();
    assert_eq!(saved.get("webkitDmabuf"), Some(&serde_json::Value::Bool(true)));
    assert_eq!(saved.get("repoRoot").and_then(|v| v.as_str()), Some("/tmp/repo"));
    assert_eq!(saved.get("other").and_then(|v| v.as_u64()), Some(1));

    let off = set_webkit_dmabuf(false).unwrap();
    assert!(!off.webkit_dmabuf);
    assert!(!desired_dmabuf());

    // Safety: this test is the only one touching process env.
    unsafe {
      std::env::set_var(APP_OVERRIDE_ENV, "1");
    }
    assert!(desired_dmabuf());
    let snap = snapshot();
    assert!(snap.webkit_dmabuf);
    assert_eq!(snap.env_override.as_deref(), Some("1"));
    unsafe {
      std::env::remove_var(APP_OVERRIDE_ENV);
    }

    *CONFIG_DIR_OVERRIDE.lock().unwrap() = None;
    #[cfg(target_os = "linux")]
    {
      *STATE_DIR_OVERRIDE.lock().unwrap() = None;
    }
    let _ = fs::remove_dir_all(&root);
  }
}
