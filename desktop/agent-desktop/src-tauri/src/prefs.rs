/**
 * Desktop-only preferences that must be known BEFORE the webview exists.
 *
 * `WEBKIT_DISABLE_DMABUF_RENDERER` is read by WebKitGTK when it creates the
 * rendering surface, so a localStorage setting (only available after the page
 * boots) cannot control it. Persist the choice in `~/.config/waw/desktop.json`
 * — the same file that holds `repoRoot` — and read it in `main()`.
 */
use std::fs;
use std::path::{Path, PathBuf};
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
const APP_SET_ENV: &str = "WAW_DMABUF_APPLIED";
const LAUNCH_GUARD_FILE: &str = "graphics-guard.json";
/** A launch older than this is not worth judging; treat it as stale. */
const LAUNCH_RECORD_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphicsPrefs {
  /// Stored preference: true = keep WebKit's DMABUF renderer enabled.
  pub webkit_dmabuf: bool,
  /// True when the current process actually has DMABUF enabled.
  pub dmabuf_active: bool,
  /// `WAW_WEBKIT_DMABUF` when set; it wins over the stored preference.
  pub env_override: Option<String>,
  /// The stored value differs from what this process booted with.
  pub restart_required: bool,
}

fn config_path() -> Option<PathBuf> {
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

/** Turn the renderer off for this process, remembering that we chose it. */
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
enum LaunchVerdict {
  /** No usable record: this is the first launch, or the last one was old. */
  Fresh,
  /** Another process owns the guard file — a second launch of the same app. */
  Running,
  /** The previous process died inside the crash window. */
  Crashed,
}

#[derive(Deserialize, Serialize)]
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

fn state_dir() -> Option<PathBuf> {
  dirs::state_dir()
    .or_else(dirs::data_local_dir)
    .map(|dir| dir.join("waw"))
}

fn launch_guard_path() -> Option<PathBuf> {
  state_dir().map(|dir| dir.join(LAUNCH_GUARD_FILE))
}

fn now_millis() -> u128 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|elapsed| elapsed.as_millis())
    .unwrap_or(0)
}

#[cfg(unix)]
fn pid_alive(pid: u32) -> bool {
  // Safety: signal 0 only performs the existence/permission check.
  unsafe { libc::kill(pid as i32, 0) == 0 }
}

#[cfg(not(unix))]
fn pid_alive(_pid: u32) -> bool {
  false
}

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
pub fn note_clean_exit() {
  let Some(path) = launch_guard_path() else {
    return;
  };
  if read_launch_record(&path).is_some_and(|record| record.pid == std::process::id()) {
    let _ = fs::remove_file(path);
  }
}

/**
 * Apply the DMABUF choice before Tauri creates the webview.
 *
 * An explicit `WEBKIT_DISABLE_DMABUF_RENDERER` in the environment always wins:
 * a user who launched with the workaround must not get it silently removed.
 */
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
  // DMABUF is requested. If the previous launch died before its webview came
  // up, this display stack cannot drive the renderer (Wayland answers with a
  // protocol error and GDK aborts). Fall back for this run and persist the
  // choice, so the app comes up instead of crash-looping.
  let verdict = launch_guard_path()
    .map(|path| launch_verdict_at(&path))
    .unwrap_or(LaunchVerdict::Fresh);
  match verdict {
    LaunchVerdict::Crashed => {
      disable_dmabuf();
      let _ = set_webkit_dmabuf(false);
      eprintln!(
        "[graphics] previous launch crashed with DMABUF; disabled for compatibility \
         (Wayland protocol error), stored preference turned off"
      );
    }
    LaunchVerdict::Running => {
      eprintln!("[graphics] another instance owns the graphics guard; DMABUF stays on");
    }
    LaunchVerdict::Fresh => {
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
  GraphicsPrefs {
    webkit_dmabuf: desired,
    dmabuf_active: dmabuf_active(),
    env_override: env_override(),
    restart_required: stored.is_some() && stored != Some(dmabuf_active()),
  }
}

pub fn set_webkit_dmabuf(enabled: bool) -> Result<GraphicsPrefs, String> {
  let Some(path) = config_path() else {
    return Err("无法定位用户配置目录".to_string());
  };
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

  fn guard_tmp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
      "waw-graphics-guard-{name}-{}",
      std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir.join(LAUNCH_GUARD_FILE)
  }

  fn write_record(path: &Path, pid: u32, started_at: u128, confirmed: bool) {
    let record = LaunchRecord {
      pid,
      started_at,
      confirmed,
    };
    fs::write(path, serde_json::to_string(&record).unwrap()).unwrap();
  }

  /// A pid that cannot exist, so liveness checks read "the process is gone".
  fn dead_pid() -> u32 {
    let mut pid = 4_000_000u32;
    while pid_alive(pid) {
      pid += 1;
    }
    pid
  }

  #[test]
  fn an_unconfirmed_launch_that_died_is_a_crash() {
    let path = guard_tmp("unconfirmed");
    write_record(&path, dead_pid(), now_millis().saturating_sub(500), false);
    assert_eq!(launch_verdict_at(&path), LaunchVerdict::Crashed);
    assert!(!path.exists(), "the record is consumed");
  }

  #[test]
  fn a_crash_is_still_recognised_after_a_long_relaunch_delay() {
    let path = guard_tmp("delay");
    // Ten minutes later — the user relaunched when they felt like it.
    write_record(&path, dead_pid(), now_millis().saturating_sub(600_000), false);
    assert_eq!(launch_verdict_at(&path), LaunchVerdict::Crashed);
  }

  #[test]
  fn a_confirmed_launch_that_died_is_not_a_crash() {
    let path = guard_tmp("confirmed");
    write_record(&path, dead_pid(), now_millis().saturating_sub(60_000), true);
    assert_eq!(launch_verdict_at(&path), LaunchVerdict::Fresh);
    assert!(!path.exists());
  }

  #[test]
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

    // Safety: this test is the only one touching process env and runs serially.
    unsafe {
      std::env::set_var("XDG_CONFIG_HOME", &root);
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

    let _ = fs::remove_dir_all(&root);
  }
}
