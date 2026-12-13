//! Where to find the `waw-tools` binary.
//!
//! Precedence matches the TS host (`resolveWawToolsBinary` in
//! `tui/src/host/native-tools/waw-tools.ts`), with one deliberate difference:
//! the checkout scan walks the ancestors of the working directory, so a host
//! started from `rust/crates/waw-tools-host` (the crate test working directory)
//! finds the same `native/waw-tools` tree as a host started at the repository
//! root.
//!
//! 1. `WAW_TOOLS_BIN` when it points at an existing file;
//! 2. `<ancestor>/native/waw-tools/dist/waw-tools` (nearest ancestor first);
//! 3. `<ancestor>/native/waw-tools/target/release/waw-tools`;
//! 4. the installed extras directory:
//!    `$WAW_EXTRAS_DIR/bin/waw-tools`, otherwise
//!    `$XDG_DATA_HOME/waw/extras/bin/waw-tools`, otherwise
//!    `$HOME/.local/share/waw/extras/bin/waw-tools`.
//!
//! All `dist` candidates are checked before any `target/release` candidate,
//! matching the TS order. On Windows the file name is `waw-tools.exe`.
//!
//! Discovery only answers "is there an executable-looking file". It never
//! spawns anything; a missing binary must leave the caller free to keep using
//! the TypeScript handlers.

use std::path::{Path, PathBuf};

/// Inputs of one discovery pass. Tests build this directly instead of touching
/// the process environment.
#[derive(Debug, Clone)]
pub struct DiscoveryOptions {
    /// Directory the search starts from.
    pub cwd: PathBuf,
    /// `waw-tools` or `waw-tools.exe`.
    pub binary_name: String,
    /// `WAW_TOOLS_BIN`, already resolved against `cwd` when relative.
    pub env_bin: Option<PathBuf>,
    /// Directory that holds `bin/waw-tools` (the installed extras root).
    pub extras_dir: Option<PathBuf>,
}

impl DiscoveryOptions {
    /// Read the real process environment.
    pub fn from_env() -> Self {
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        Self {
            binary_name: platform_binary_name().to_string(),
            env_bin: env_value("WAW_TOOLS_BIN").map(|value| resolve_against(&cwd, &value)),
            extras_dir: extras_dir(&cwd),
            cwd,
        }
    }
}

/// Resolve the sidecar for this process, or `None` when no candidate exists.
pub fn resolve_waw_tools_binary() -> Option<PathBuf> {
    resolve_with(&DiscoveryOptions::from_env())
}

/// Resolve the sidecar from explicit options.
pub fn resolve_with(options: &DiscoveryOptions) -> Option<PathBuf> {
    if let Some(binary) = options.env_bin.as_ref() {
        if binary.is_file() {
            return Some(binary.clone());
        }
    }

    let name = options.binary_name.as_str();
    for ancestor in options.cwd.ancestors() {
        let candidate = ancestor
            .join("native")
            .join("waw-tools")
            .join("dist")
            .join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    for ancestor in options.cwd.ancestors() {
        let candidate = ancestor
            .join("native")
            .join("waw-tools")
            .join("target")
            .join("release")
            .join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    let extras = options.extras_dir.as_ref()?.join("bin").join(name);
    extras.is_file().then_some(extras)
}

fn platform_binary_name() -> &'static str {
    if cfg!(windows) {
        "waw-tools.exe"
    } else {
        "waw-tools"
    }
}

fn env_value(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn resolve_against(cwd: &Path, value: &str) -> PathBuf {
    let path = PathBuf::from(value);
    if path.is_absolute() {
        path
    } else {
        cwd.join(path)
    }
}

fn extras_dir(cwd: &Path) -> Option<PathBuf> {
    if let Some(value) = env_value("WAW_EXTRAS_DIR") {
        return Some(resolve_against(cwd, &value));
    }
    let data = env_value("XDG_DATA_HOME")
        .map(|value| resolve_against(cwd, &value))
        .or_else(|| env_value("HOME").map(PathBuf::from))
        .or_else(|| env_value("USERPROFILE").map(PathBuf::from))?;
    Some(data.join("waw").join("extras"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write_file(path: &Path) {
        fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
        fs::write(path, b"#!/bin/sh\n").expect("write");
    }

    fn options(cwd: &Path, extras: &Path) -> DiscoveryOptions {
        DiscoveryOptions {
            cwd: cwd.to_path_buf(),
            binary_name: "waw-tools".to_string(),
            env_bin: None,
            extras_dir: Some(extras.to_path_buf()),
        }
    }

    #[test]
    fn finds_dist_from_a_nested_working_directory() {
        let root = tempfile::tempdir().expect("tempdir");
        let binary = root.path().join("native/waw-tools/dist/waw-tools");
        write_file(&binary);
        let cwd = root.path().join("rust/crates/waw-tools-host");
        fs::create_dir_all(&cwd).expect("mkdir");

        let found = resolve_with(&options(&cwd, &root.path().join("extras")));
        assert_eq!(found, Some(binary));
    }

    #[test]
    fn prefers_dist_over_target_release() {
        let root = tempfile::tempdir().expect("tempdir");
        let dist = root.path().join("native/waw-tools/dist/waw-tools");
        let release = root
            .path()
            .join("native/waw-tools/target/release/waw-tools");
        write_file(&dist);
        write_file(&release);

        let found = resolve_with(&options(root.path(), &root.path().join("extras")));
        assert_eq!(found, Some(dist));
    }

    #[test]
    fn falls_back_to_target_release() {
        let root = tempfile::tempdir().expect("tempdir");
        let release = root
            .path()
            .join("native/waw-tools/target/release/waw-tools");
        write_file(&release);

        let found = resolve_with(&options(root.path(), &root.path().join("extras")));
        assert_eq!(found, Some(release));
    }

    #[test]
    fn env_override_wins_even_when_the_checkout_has_a_binary() {
        let root = tempfile::tempdir().expect("tempdir");
        write_file(&root.path().join("native/waw-tools/dist/waw-tools"));
        let custom = root.path().join("custom/waw-tools");
        write_file(&custom);

        let mut options = options(root.path(), &root.path().join("extras"));
        options.env_bin = Some(custom.clone());
        assert_eq!(resolve_with(&options), Some(custom));
    }

    #[test]
    fn ignores_a_missing_env_override() {
        let root = tempfile::tempdir().expect("tempdir");
        let dist = root.path().join("native/waw-tools/dist/waw-tools");
        write_file(&dist);

        let mut options = options(root.path(), &root.path().join("extras"));
        options.env_bin = Some(root.path().join("missing/waw-tools"));
        assert_eq!(resolve_with(&options), Some(dist));
    }

    #[test]
    fn uses_the_extras_directory_last() {
        let root = tempfile::tempdir().expect("tempdir");
        let extras = root.path().join("extras");
        let binary = extras.join("bin/waw-tools");
        write_file(&binary);

        let found = resolve_with(&options(&root.path().join("empty"), &extras));
        assert_eq!(found, Some(binary));
    }

    #[test]
    fn reports_none_when_nothing_exists() {
        let root = tempfile::tempdir().expect("tempdir");
        assert_eq!(
            resolve_with(&options(root.path(), &root.path().join("extras"))),
            None
        );
    }
}
