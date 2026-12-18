//! Shared workspace path-fence helpers for the Rust tool runtime.
//!
//! Every filesystem tool resolves model-supplied paths through
//! `fs::resolve_against_root`, which validates Win32 alias segments, checks the
//! lexical containment, and then canonicalizes both root and target so a
//! symlink/junction inside the workspace cannot point operations outside it.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Are the components of `target` inside `root`? Windows compares without case.
pub fn within_root(root: &Path, target: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut root_parts = root.components();
        let mut target_parts = target.components();
        loop {
            match (root_parts.next(), target_parts.next()) {
                (None, _) => return true,
                (Some(_), None) => return false,
                (Some(a), Some(b)) => {
                    let a = a.as_os_str().to_string_lossy().to_lowercase();
                    let b = b.as_os_str().to_string_lossy().to_lowercase();
                    if a != b {
                        return false;
                    }
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        target == root || target.starts_with(root)
    }
}

/// Does Windows treat this segment (with or without an extension) as a device?
pub fn is_reserved_windows_device_name(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    if let Some(rest) = upper
        .strip_prefix("COM")
        .or_else(|| upper.strip_prefix("LPT"))
    {
        return matches!(rest, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9");
    }
    false
}

/// Why a raw segment is unsafe under Win32 aliasing, or None when ordinary.
pub fn unsafe_segment_reason(segment: &str) -> Option<&'static str> {
    if segment.is_empty() || segment == "." || segment == ".." {
        return None;
    }
    if segment.chars().any(char::is_control) {
        return Some("control character");
    }
    if segment.contains(':') {
        return Some("colon");
    }
    if segment.ends_with(' ') || segment.ends_with('.') {
        return Some("trailing dot or space");
    }
    if is_reserved_windows_device_name(segment) {
        return Some("reserved device name");
    }
    None
}

/// Reject path spellings Win32 would normalize into a traversal or device name
/// (`.. `, `foo.`, `NUL.txt`, `a:b`) and drive-relative forms (`C:foo`).
pub fn validate_target_segments(target: &str) -> Result<(), String> {
    if target.contains('\0') {
        return Err("control character".to_string());
    }
    let bytes = target.as_bytes();
    let body: &str = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        if bytes.len() >= 3 && (bytes[2] == b'/' || bytes[2] == b'\\') {
            &target[2..]
        } else {
            return Err("drive-relative path".to_string());
        }
    } else {
        target
    };
    for segment in body.split(|c| c == '/' || c == '\\') {
        if let Some(reason) = unsafe_segment_reason(segment) {
            return Err(reason.to_string());
        }
    }
    Ok(())
}

/// Canonicalize `path`, tolerating a suffix that does not exist yet: the
/// nearest existing ancestor is canonicalized and the missing suffix appended.
/// A dangling symlink or resolution error fails closed.
pub fn canonicalize_best_effort(path: &Path) -> Result<PathBuf, String> {
    let mut missing: Vec<OsString> = Vec::new();
    let mut current = path.to_path_buf();
    loop {
        if let Ok(real) = fs::canonicalize(&current) {
            let mut out = real;
            for part in missing.iter().rev() {
                out.push(part);
            }
            return Ok(out);
        }
        // The component exists (e.g. a dangling symlink or a loop) but could
        // not be resolved; walking up would silently discard the link.
        // Re-try canonicalize once if a non-symlink appeared concurrently
        // between the two syscalls (Windows/parallel writes).
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if !meta.file_type().is_symlink() {
                if let Ok(real) = fs::canonicalize(&current) {
                    let mut out = real;
                    for part in missing.iter().rev() {
                        out.push(part);
                    }
                    return Ok(out);
                }
            }
            return Err(format!("cannot resolve path '{}'", path.display()));
        }
        match (current.parent(), current.file_name()) {
            (Some(parent), Some(name)) if parent != current => {
                missing.push(name.to_os_string());
                current = parent.to_path_buf();
            }
            _ => return Err(format!("cannot resolve path '{}'", path.display())),
        }
    }
}

/// Refuse to write/modify an existing final path that is a symlink.
pub fn reject_symlink_target(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "refusing to write through symlink: {}",
            path.display()
        )),
        Ok(_) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(format!("cannot inspect '{}': {err}", path.display())),
    }
}
