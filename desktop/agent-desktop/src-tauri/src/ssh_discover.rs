//! 启动时扫描本机 `~/.ssh/config` 与私钥，供桌面设置表单选用。

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigHost {
  /// `Host` 别名；多别名行会为每个别名各生成一条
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
  // OpenSSH on Windows also accepts `~\.ssh\id_ed25519`.
  if let Some(rest) = trimmed
    .strip_prefix("~/")
    .or_else(|| trimmed.strip_prefix("~\\"))
  {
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
  let mut aliases: Vec<String> = Vec::new();
  let mut in_match = false;

  // `Host a b` defines both names; `Match` settings are conditional and cannot
  // be evaluated here, so they are skipped rather than attached to the previous
  // Host.
  let flush = |current: &mut Option<SshConfigHost>,
               aliases: &mut Vec<String>,
               hosts: &mut Vec<SshConfigHost>| {
    if let Some(h) = current.take() {
      for alias in aliases.drain(..) {
        let mut copy = h.clone();
        copy.alias = alias;
        hosts.push(copy);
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

    if key.eq_ignore_ascii_case("Match") {
      flush(&mut current, &mut aliases, &mut hosts);
      in_match = true;
      continue;
    }

    if key.eq_ignore_ascii_case("Host") {
      flush(&mut current, &mut aliases, &mut hosts);
      in_match = false;
      aliases = value
        .split_whitespace()
        .filter(|a| *a != "*")
        .map(str::to_owned)
        .collect();
      if aliases.is_empty() {
        continue;
      }
      current = Some(SshConfigHost {
        alias: aliases[0].clone(),
        host_name: None,
        user: None,
        port: None,
        identity_file: None,
      });
      continue;
    }

    if in_match {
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
  flush(&mut current, &mut aliases, &mut hosts);
  hosts
}

/// `*`-only wildcard match, enough for `Include config.d/*`.
fn wildcard_match(pattern: &str, name: &str) -> bool {
  let parts: Vec<&str> = pattern.split('*').collect();
  if parts.len() == 1 {
    return pattern == name;
  }
  let mut rest = name;
  let first = parts[0];
  if !rest.starts_with(first) {
    return false;
  }
  rest = &rest[first.len()..];
  for part in &parts[1..parts.len() - 1] {
    if part.is_empty() {
      continue;
    }
    match rest.find(part) {
      Some(at) => rest = &rest[at + part.len()..],
      None => return false,
    }
  }
  let last = parts[parts.len() - 1];
  last.is_empty() || rest.ends_with(last)
}

fn expand_include(pattern: &str, home: &Path, ssh_dir: &Path) -> Vec<PathBuf> {
  let expanded = expand_tilde(pattern, home);
  let full = if expanded.is_absolute() {
    expanded
  } else {
    ssh_dir.join(expanded)
  };
  if !full.to_string_lossy().contains('*') {
    return if full.is_file() { vec![full] } else { Vec::new() };
  }
  let dir = full
    .parent()
    .map(Path::to_path_buf)
    .unwrap_or_else(|| PathBuf::from("/"));
  let base = full
    .file_name()
    .map(|name| name.to_string_lossy().into_owned())
    .unwrap_or_default();
  let mut out = Vec::new();
  if let Ok(read) = fs::read_dir(&dir) {
    for item in read.flatten() {
      if wildcard_match(&base, &item.file_name().to_string_lossy()) {
        out.push(item.path());
      }
    }
  }
  out.sort();
  out
}

/// Read a config with its `Include` directives spliced in, the way OpenSSH
/// does; hosts defined in `~/.ssh/config.d/*` were otherwise invisible.
fn read_config_tree(
  path: &Path,
  home: &Path,
  ssh_dir: &Path,
  warnings: &mut Vec<String>,
  seen: &mut Vec<PathBuf>,
  depth: usize,
) -> String {
  if depth > 8 || seen.iter().any(|p| p == path) {
    warnings.push(format!(
      "SSH config Include 循环或层级过深：{}",
      path.display()
    ));
    return String::new();
  }
  seen.push(path.to_path_buf());
  let text = match fs::read_to_string(path) {
    Ok(text) => text,
    Err(err) => {
      warnings.push(format!("无法读取 {}：{err}", path.display()));
      return String::new();
    }
  };
  let mut out = String::new();
  for line in text.lines() {
    let bare = line.split('#').next().unwrap_or("").trim();
    let mut parts = bare.split_whitespace();
    let is_include = parts
      .next()
      .map(|key| key.eq_ignore_ascii_case("Include"))
      .unwrap_or(false);
    if !is_include {
      out.push_str(line);
      out.push('\n');
      continue;
    }
    let patterns: Vec<&str> = parts.collect();
    if patterns.is_empty() {
      out.push_str(line);
      out.push('\n');
      continue;
    }
    for pattern in patterns {
      let files = expand_include(pattern, home, ssh_dir);
      if files.is_empty() {
        warnings.push(format!("SSH config Include 未匹配到文件：{pattern}"));
      }
      for file in files {
        out.push_str(&read_config_tree(&file, home, ssh_dir, warnings, seen, depth + 1));
      }
    }
  }
  out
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
    let mut seen = Vec::new();
    let text = read_config_tree(&config_path, &home, &dir, &mut warnings, &mut seen, 0);
    (
      parse_ssh_config(&text, &home),
      Some(config_path.to_string_lossy().into_owned()),
    )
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
    // Path separators differ by platform: compare the file name and the
    // directory the tilde expanded into, not a POSIX-shaped string.
    let identity = hosts[0].identity_file.clone().unwrap();
    assert_eq!(
      Path::new(&identity).file_name().and_then(|name| name.to_str()),
      Some("id_ed25519")
    );
    assert!(
      Path::new(&identity).parent().is_some_and(|dir| dir.ends_with(".ssh")),
      "{identity} is not under the home .ssh directory"
    );
  }

  #[test]
  fn emits_every_alias_and_skips_match_settings() {
    let text = r#"
Host a b
  HostName 10.0.0.2
  User deploy
Match host 10.0.0.2
  User root
  Port 2222
"#;
    let hosts = parse_ssh_config(text, Path::new("/home/me"));
    assert_eq!(
      hosts.iter().map(|h| h.alias.as_str()).collect::<Vec<_>>(),
      ["a", "b"]
    );
    assert!(hosts.iter().all(|h| h.user.as_deref() == Some("deploy")));
    assert!(hosts.iter().all(|h| h.port.is_none()));
  }

  #[test]
  fn wildcard_match_handles_include_patterns() {
    assert!(wildcard_match("*.conf", "extra.conf"));
    assert!(wildcard_match("config.d/*", "config.d/a"));
    assert!(!wildcard_match("*.conf", "extra.txt"));
  }
}
