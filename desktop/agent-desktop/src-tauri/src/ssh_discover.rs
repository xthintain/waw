//! 启动时扫描本机 `~/.ssh/config` 与私钥，供桌面设置表单选用。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
  /// `Host` 别名（可能含空格分隔的多别名，取第一个）
  pub alias: String,
  pub host_name: Option<String>,
  pub user: Option<String>,
  pub port: Option<u16>,
  pub identity_file: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshPrivateKey {
  pub name: String,
  pub path: String,
  /// 是否看起来像带口令的加密私钥（BEGIN … ENCRYPTED）
  pub encrypted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshDiscoverResult {
  pub ssh_dir: String,
  pub config_path: Option<String>,
  pub hosts: Vec<SshConfigHost>,
  pub keys: Vec<SshPrivateKey>,
  pub warnings: Vec<String>,
}

fn ssh_dir() -> Result<PathBuf, String> {
  let home = dirs::home_dir().ok_or_else(|| "无法解析家目录".to_string())?;
  Ok(home.join(".ssh"))
}

fn expand_tilde(raw: &str, home: &Path) -> PathBuf {
  let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
  if let Some(rest) = trimmed.strip_prefix("~/") {
    return home.join(rest);
  }
  if trimmed == "~" {
    return home.to_path_buf();
  }
  PathBuf::from(trimmed)
}

fn parse_ssh_config(text: &str, home: &Path) -> Vec<SshConfigHost> {
  let mut hosts: Vec<SshConfigHost> = Vec::new();
  let mut current: Option<SshConfigHost> = None;

  let flush = |current: &mut Option<SshConfigHost>, hosts: &mut Vec<SshConfigHost>| {
    if let Some(h) = current.take() {
      if h.alias != "*" && !h.alias.is_empty() {
        hosts.push(h);
      }
    }
  };

  for raw_line in text.lines() {
    let line = raw_line.split('#').next().unwrap_or("").trim();
    if line.is_empty() {
      continue;
    }
    let mut parts = line.split_whitespace();
    let key = match parts.next() {
      Some(k) => k,
      None => continue,
    };
    let value = parts.collect::<Vec<_>>().join(" ");
    if value.is_empty() && !key.eq_ignore_ascii_case("Host") {
      continue;
    }

    if key.eq_ignore_ascii_case("Host") {
      flush(&mut current, &mut hosts);
      let alias = value
        .split_whitespace()
        .find(|a| *a != "*")
        .unwrap_or("")
        .to_string();
      if alias.is_empty() {
        current = None;
        continue;
      }
      current = Some(SshConfigHost {
        alias,
        host_name: None,
        user: None,
        port: None,
        identity_file: None,
      });
      continue;
    }

    let Some(ref mut h) = current else { continue };
    if key.eq_ignore_ascii_case("HostName") {
      h.host_name = Some(value);
    } else if key.eq_ignore_ascii_case("User") {
      h.user = Some(value);
    } else if key.eq_ignore_ascii_case("Port") {
      if let Ok(p) = value.parse::<u16>() {
        h.port = Some(p);
      }
    } else if key.eq_ignore_ascii_case("IdentityFile") {
      h.identity_file = Some(expand_tilde(&value, home).to_string_lossy().into_owned());
    }
  }
  flush(&mut current, &mut hosts);
  hosts
}

fn looks_like_private_key(path: &Path) -> Option<(bool, String)> {
  let name = path.file_name()?.to_string_lossy().into_owned();
  if name.ends_with(".pub")
    || name == "config"
    || name == "known_hosts"
    || name == "known_hosts.old"
    || name == "authorized_keys"
    || name.starts_with("known_hosts")
  {
    return None;
  }
  let meta = fs::metadata(path).ok()?;
  if !meta.is_file() || meta.len() == 0 || meta.len() > 64 * 1024 {
    return None;
  }
  let head = fs::read_to_string(path).ok()?;
  let trimmed = head.trim_start();
  if !trimmed.starts_with("-----BEGIN") || !trimmed.contains("PRIVATE KEY") {
    return None;
  }
  // PEM: ENCRYPTED. OpenSSH: bcrypt kdf is base64 "YmNyeXB0" (unencrypted uses "none").
  let encrypted = trimmed.contains("ENCRYPTED")
    || trimmed.contains("Proc-Type: 4,ENCRYPTED")
    || (trimmed.contains("OPENSSH PRIVATE KEY") && trimmed.contains("YmNyeXB0"));
  Some((encrypted, name))
}

fn list_private_keys(dir: &Path) -> Vec<SshPrivateKey> {
  let read = match fs::read_dir(dir) {
    Ok(r) => r,
    Err(_) => return Vec::new(),
  };
  let mut keys = Vec::new();
  for item in read.flatten() {
    let path = item.path();
    if let Some((encrypted, name)) = looks_like_private_key(&path) {
      keys.push(SshPrivateKey {
        name,
        path: path.to_string_lossy().into_owned(),
        encrypted,
      });
    }
  }
  keys.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
  keys
}

#[tauri::command]
pub fn ssh_discover() -> Result<SshDiscoverResult, String> {
  let home = dirs::home_dir().ok_or_else(|| "无法解析家目录".to_string())?;
  let dir = ssh_dir()?;
  let mut warnings = Vec::new();
  if !dir.is_dir() {
    warnings.push(format!("未找到 {}，将使用空列表", dir.display()));
    return Ok(SshDiscoverResult {
      ssh_dir: dir.to_string_lossy().into_owned(),
      config_path: None,
      hosts: Vec::new(),
      keys: Vec::new(),
      warnings,
    });
  }

  let config_path = dir.join("config");
  let (hosts, config_path_str) = if config_path.is_file() {
    match fs::read_to_string(&config_path) {
      Ok(text) => (
        parse_ssh_config(&text, &home),
        Some(config_path.to_string_lossy().into_owned()),
      ),
      Err(e) => {
        warnings.push(format!("无法读取 SSH config：{e}"));
        (Vec::new(), Some(config_path.to_string_lossy().into_owned()))
      }
    }
  } else {
    warnings.push("未找到 ~/.ssh/config".into());
    (Vec::new(), None)
  };

  let keys = list_private_keys(&dir);
  if keys.is_empty() {
    warnings.push("未在 ~/.ssh 发现可用私钥".into());
  }

  Ok(SshDiscoverResult {
    ssh_dir: dir.to_string_lossy().into_owned(),
    config_path: config_path_str,
    hosts,
    keys,
    warnings,
  })
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::path::Path;

  #[test]
  fn parses_host_block() {
    let text = r#"
Host myserver
  HostName 10.0.0.2
  User oem
  Port 2222
  IdentityFile ~/.ssh/id_ed25519

Host *
  StrictHostKeyChecking accept-new
"#;
    let hosts = parse_ssh_config(text, Path::new("/home/me"));
    assert_eq!(hosts.len(), 1);
    assert_eq!(hosts[0].alias, "myserver");
    assert_eq!(hosts[0].host_name.as_deref(), Some("10.0.0.2"));
    assert_eq!(hosts[0].user.as_deref(), Some("oem"));
    assert_eq!(hosts[0].port, Some(2222));
    assert!(hosts[0]
      .identity_file
      .as_ref()
      .unwrap()
      .ends_with("/.ssh/id_ed25519"));
  }
}
