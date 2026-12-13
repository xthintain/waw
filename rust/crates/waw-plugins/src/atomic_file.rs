//! Atomic file replacement for plugin state.
//!
//! Node's hub writes state files in place. Rust keeps the same JSON shape but
//! uses write-temp + rename so a crash never leaves a half-written
//! `plugin-hub.json` / `plugin-slots.json` behind (SPEC §5: every write path
//! gets an atomic-write test).

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

/// Write `body` to `path` atomically.
///
/// The temporary file lives beside the target so the rename stays on one
/// filesystem. Windows cannot rename over an existing file, so the fallback
/// removes the destination first; Linux never takes that branch.
pub(crate) fn write_atomic(path: &Path, body: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let temporary = temporary_path(path);
    {
        let mut file = File::create(&temporary)?;
        file.write_all(body.as_bytes())?;
        file.sync_all()?;
    }
    match fs::rename(&temporary, path) {
        Ok(()) => Ok(()),
        Err(error) => {
            if cfg!(windows) && path.exists() {
                let _ = fs::remove_file(path);
                match fs::rename(&temporary, path) {
                    Ok(()) => Ok(()),
                    Err(second) => {
                        let _ = fs::remove_file(&temporary);
                        Err(second)
                    }
                }
            } else {
                let _ = fs::remove_file(&temporary);
                Err(error)
            }
        }
    }
}

/// The sibling temporary name. Concurrent writers in one process are
/// serialized by the callers, so the pid is enough to avoid clashing with a
/// second process.
fn temporary_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "plugin-state".to_string());
    path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()))
}

/// Same-file rename leaves no temporary behind and preserves the exact body.
#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn atomic_write_replaces_body_and_leaves_no_temp_file() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("nested/plugin-hub.json");
        write_atomic(&path, "{\"entries\":[]}\n").unwrap();
        write_atomic(&path, "{\"entries\":[1]}\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{\"entries\":[1]}\n"
        );
        let leftovers: Vec<_> = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temporary file leaked: {leftovers:?}");
    }
}
