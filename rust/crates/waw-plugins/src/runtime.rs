//! Command lookup used to explain a failed MCP spawn.
//!
//! The MCP SDK only says the transport closed when a child fails to start. A
//! user whose `command` is `node` but who has no Node runtime installed should
//! read that, not a protocol error, so a failed spawn adds the same diagnosis
//! as `tui/src/plugin-hub/command-exists.ts`:
//! `command not found: "node" — check the program name, or that it is
//! installed and on PATH`.
//!
//! This is diagnosis only, never a pre-flight gate: a false negative at spawn
//! time is still reported by the OS error, and the check never decides whether
//! a plugin may start.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::io;
use std::path::Path;

/// Whether `command` resolves with the current process environment.
pub fn command_exists(command: &str) -> bool {
    command_exists_with(
        command,
        std::env::var_os("PATH").as_deref(),
        std::env::var_os("PATHEXT").as_deref(),
        cfg!(windows),
    )
}

/// Testable lookup: a path must exist; a bare name is searched on `PATH`
/// (plus `PATHEXT` on Windows).
pub(crate) fn command_exists_with(
    command: &str,
    path: Option<&OsStr>,
    pathext: Option<&OsStr>,
    windows: bool,
) -> bool {
    let command = command.trim();
    if command.is_empty() {
        return false;
    }
    if command.contains('/') || command.contains('\\') {
        return Path::new(command).exists();
    }
    let Some(path) = path else {
        return false;
    };
    let delimiter = if windows { ';' } else { ':' };
    let extensions: Vec<String> = if windows {
        let raw = pathext
            .and_then(OsStr::to_str)
            .unwrap_or(".COM;.EXE;.BAT;.CMD");
        std::iter::once(String::new())
            .chain(
                raw.split(';')
                    .filter(|extension| !extension.is_empty())
                    .map(str::to_string),
            )
            .collect()
    } else {
        vec![String::new()]
    };
    path.to_string_lossy()
        .split(delimiter)
        .filter(|directory| !directory.is_empty())
        .any(|directory| {
            extensions.iter().any(|extension| {
                Path::new(directory)
                    .join(format!("{command}{extension}"))
                    .exists()
            })
        })
}

/// Explain a `Command::spawn` failure using the environment the child would
/// have received.
pub(crate) fn spawn_failure_reason(
    command: &str,
    env: &BTreeMap<String, String>,
    error: &io::Error,
) -> String {
    if error.kind() == io::ErrorKind::NotFound {
        let path = env.get("PATH").map(OsStr::new);
        let pathext = env.get("PATHEXT").map(OsStr::new);
        if !command_exists_with(command, path, pathext, cfg!(windows)) {
            return format!(
                "command not found: \"{command}\" — check the program name, or that it is installed and on PATH"
            );
        }
    }
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn bare_names_are_searched_on_the_supplied_path() {
        let dir = tempdir().unwrap();
        let executable = dir.path().join("waw-fake-node");
        std::fs::write(&executable, "#!/bin/sh\n").unwrap();
        let path = dir.path().as_os_str();
        assert!(command_exists_with(
            "waw-fake-node",
            Some(path),
            None,
            false
        ));
        assert!(!command_exists_with(
            "missing-node",
            Some(path),
            None,
            false
        ));
    }

    #[test]
    fn path_commands_are_checked_directly() {
        let dir = tempdir().unwrap();
        let executable = dir.path().join("node");
        std::fs::write(&executable, "#!/bin/sh\n").unwrap();
        let as_text = executable.to_string_lossy().into_owned();
        assert!(command_exists_with(&as_text, None, None, false));
        assert!(!command_exists_with("./does-not-exist", None, None, false));
        assert!(!command_exists_with("  ", None, None, false));
    }

    #[test]
    fn windows_candidates_try_pathext() {
        let dir = tempdir().unwrap();
        std::fs::write(dir.path().join("node.EXE"), "").unwrap();
        let path = dir.path().as_os_str();
        assert!(command_exists_with("node", Some(path), None, true));
        assert!(!command_exists_with("node", Some(path), None, false));
    }

    #[test]
    fn missing_node_runtime_is_explained_honestly() {
        let empty = tempdir().unwrap();
        let mut env = BTreeMap::new();
        env.insert(
            "PATH".to_string(),
            empty.path().to_string_lossy().into_owned(),
        );
        let error = io::Error::new(io::ErrorKind::NotFound, "spawn failed");
        let reason = spawn_failure_reason("node", &env, &error);
        assert!(reason.contains("command not found: \"node\""));
        assert!(reason.contains("installed and on PATH"));
    }

    #[test]
    fn non_not_found_errors_keep_the_os_text() {
        let env = BTreeMap::new();
        let error = io::Error::new(io::ErrorKind::PermissionDenied, "denied");
        assert_eq!(spawn_failure_reason("node", &env, &error), "denied");
    }
}
