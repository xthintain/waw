use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
  pub name: String,
  pub path: String,
  pub is_dir: bool,
}

fn normalize(path: &Path) -> PathBuf {
  path.to_path_buf()
}

/// Dotfiles everywhere; on Windows also the HIDDEN attribute (`desktop.ini`,
/// `AppData`-style entries).
#[cfg(windows)]
fn is_hidden(meta: &fs::Metadata, name: &str) -> bool {
  use std::os::windows::fs::MetadataExt;
  const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
  name.starts_with('.') || meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0
}

#[cfg(not(windows))]
fn is_hidden(_meta: &fs::Metadata, name: &str) -> bool {
  name.starts_with('.')
}

#[tauri::command]
pub fn fs_home_dir() -> Result<String, String> {
  dirs::home_dir()
    .map(|p| p.to_string_lossy().into_owned())
    .ok_or_else(|| "无法解析家目录".to_string())
}

#[tauri::command]
pub fn fs_list_dir(path: String) -> Result<Vec<FsEntry>, String> {
  let trimmed = path.trim();
  // An empty path means "start here". `/` is not absolute on Windows (no drive),
  // so resolve to the home directory instead of failing the first browse.
  let root = if trimmed.is_empty() {
    dirs::home_dir().ok_or_else(|| "无法解析家目录".to_string())?
  } else {
    normalize(Path::new(trimmed))
  };
  if !root.is_absolute() {
    return Err("需要绝对路径".into());
  }
  let meta = fs::metadata(&root).map_err(|e| format!("无法访问：{e}"))?;
  if !meta.is_dir() {
    return Err("不是目录".into());
  }

  let mut entries = Vec::new();
  let read = fs::read_dir(&root).map_err(|e| format!("无法读取：{e}"))?;
  for item in read {
    let item = match item {
      Ok(v) => v,
      Err(_) => continue,
    };
    let name = item.file_name().to_string_lossy().into_owned();
    if name == "." || name == ".." {
      continue;
    }
    let meta = match item.metadata() {
      Ok(meta) => meta,
      Err(_) => continue,
    };
    // Skip hidden by default for a calmer project picker.
    if is_hidden(&meta, &name) {
      continue;
    }
    let is_dir = meta.is_dir();
    let full = item.path();
    entries.push(FsEntry {
      name,
      path: full.to_string_lossy().into_owned(),
      is_dir,
    });
  }

  entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
    (true, false) => std::cmp::Ordering::Less,
    (false, true) => std::cmp::Ordering::Greater,
    _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
  });

  Ok(entries)
}
