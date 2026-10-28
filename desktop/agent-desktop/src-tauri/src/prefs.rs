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

use serde::{Deserialize, Serialize};

const DMABUF_DISABLE_ENV: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
const APP_OVERRIDE_ENV: &str = "WAW_WEBKIT_DMABUF";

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
    // Safety: called from main() before GTK/Tauri start any thread.
    unsafe { std::env::set_var(DMABUF_DISABLE_ENV, "1") };
    eprintln!(
      "[graphics] DMABUF disabled (stored preference off{})",
      if env_override().is_some() { ", env override" } else { "" }
    );
  } else {
    eprintln!("[graphics] DMABUF enabled (faster WebKitGTK path)");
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
