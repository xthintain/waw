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
  // Keep absolute paths; collapse trailing slash for display consistency.
  if path.as_os_str().is_empty() {
    return PathBuf::from("/");
  }
  path.to_path_buf()
}

#[tauri::command]
pub fn fs_home_dir() -> Result<String, String> {
  dirs::home_dir()
    .map(|p| p.to_string_lossy().into_owned())
    .ok_or_else(|| "无法解析家目录".to_string())
}

#[tauri::command]
pub fn fs_list_dir(path: String) -> Result<Vec<FsEntry>, String> {
  let root = normalize(Path::new(path.trim()));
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
    // Skip hidden by default for a calmer project picker.
    if name.starts_with('.') {
      continue;
    }
    let file_type = match item.file_type() {
      Ok(t) => t,
      Err(_) => continue,
    };
    let is_dir = file_type.is_dir();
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
