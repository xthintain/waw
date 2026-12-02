//! Locating the TUI host runtime.
//!
//! The shell can run a host from three places: the self-contained bundle
//! shipped inside the installer (`resource_dir()/resources/host`), a bundle the
//! user installed with `install-local.sh` / `install-desktop-win.ps1`, or the
//! source tree. `WAW_HOST_BUNDLE` overrides all of them for development.
//!
//! A bundle is recognised by the files the host needs: a `package.json`,
//! `dist/host/http-host-entry.js` and `node_modules/`. Installer bundles also
//! carry `node/bin/node` (Unix) or `node/node.exe` (Windows); when present it is
//! preferred over whatever Node the system has.

use std::path::{Path, PathBuf};

/// Whether `path` looks like a host bundle (not a source checkout).
pub fn is_host_bundle(path: &Path) -> bool {
    path.join("package.json").is_file()
        && path.join("dist/host/http-host-entry.js").is_file()
        && path.join("node_modules").is_dir()
}

/// The first valid bundle, in priority order.
pub fn resolve_host_bundle(
    explicit: Option<PathBuf>,
    resource_dirs: &[PathBuf],
    data_dirs: &[PathBuf],
) -> Option<PathBuf> {
    explicit
        .filter(|path| is_host_bundle(path))
        .into_iter()
        .chain(resource_dirs.iter().cloned())
        .chain(data_dirs.iter().cloned())
        .find(|path| is_host_bundle(path))
}

/// `<bundle>/node/bin/node` or `<bundle>/node/node.exe`, when present.
pub fn bundled_node_path(bundle: &Path) -> Option<PathBuf> {
    let relative: &[&str] = if cfg!(windows) {
        &["node", "node.exe"]
    } else {
        &["node", "bin", "node"]
    };
    let mut path = bundle.to_path_buf();
    for part in relative {
        path.push(part);
    }
    path.is_file().then_some(path)
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|meta| meta.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable(path: &Path) -> bool {
    path.is_file()
}

/// The Node binary to spawn: the bundle's own first, then the system's.
pub fn find_node(bundle: Option<&Path>) -> PathBuf {
    if let Some(bundle) = bundle {
        if let Some(node) = bundled_node_path(bundle) {
            if is_executable(&node) {
                return node;
            }
        }
    }
    system_node()
}

/// Node locations this project has historically used, then `PATH`.
fn system_node() -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        let relatives: &[&str] = if cfg!(windows) {
            &[
                r"AppData\Roaming\nvm\current\node.exe",
                r"scoop\apps\nodejs\current\node.exe",
                r"AppData\Local\Programs\nodejs\node.exe",
            ]
        } else {
            &[".local/bin/node", ".nvm/versions/node/current/bin/node"]
        };
        candidates.extend(relatives.iter().map(|rel| home.join(rel)));
    }
    if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = std::env::var_os(var) {
                candidates.push(PathBuf::from(base).join("nodejs/node.exe"));
            }
        }
    }
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_bundle(tag: &str, valid: bool) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "waw-host-locate-{}-{tag}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(dir.join("dist/host")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        if valid {
            std::fs::write(dir.join("package.json"), "{}").unwrap();
            std::fs::write(dir.join("dist/host/http-host-entry.js"), "").unwrap();
        }
        dir
    }

    #[test]
    fn explicit_bundle_wins_and_invalid_ones_are_skipped() {
        let explicit = temp_bundle("explicit", true);
        let resource = temp_bundle("resource", true);
        let data = temp_bundle("data", true);
        let invalid = temp_bundle("invalid", false);
        let resolved = resolve_host_bundle(
            Some(explicit.clone()),
            &[invalid.clone(), resource.clone()],
            &[data.clone()],
        );
        assert_eq!(resolved.as_deref(), Some(explicit.as_path()));

        for dir in [&explicit, &resource, &data, &invalid] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn packaged_resource_beats_the_user_bundle() {
        let resource = temp_bundle("resource", true);
        let data = temp_bundle("data", true);
        let resolved = resolve_host_bundle(None, &[resource.clone()], &[data.clone()]);
        assert_eq!(resolved.as_deref(), Some(resource.as_path()));
        for dir in [&resource, &data] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn a_bundle_without_its_own_node_falls_back_to_the_system() {
        let bundle = temp_bundle("system", true);
        let node = find_node(Some(&bundle));
        assert!(!node.starts_with(&bundle), "unexpected bundled node: {node:?}");
        let _ = std::fs::remove_dir_all(&bundle);
    }
}
