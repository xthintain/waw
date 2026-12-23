//! Shared atomic file write, in-process scoped locking, and cross-process
//! lockfile primitives for the Rust tool runtime.
//!
//! Callers in `plan.rs`, `goal.rs`, `spec_store.rs`, and `spec_ops.rs` share
//! these helpers so temporary filenames are collision-free, symlink targets are
//! rejected before writing, and `.waw/plans/<sessionKey>.lock` follows the
//! same cross-process protocol as `tui/src/plugins/session-file.ts`.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;

pub const DEFAULT_LOCK_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_STALE_AFTER: Duration = Duration::from_secs(30);

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

fn is_windows_transient_io_error(error: &io::Error) -> bool {
    #[cfg(windows)]
    {
        error.kind() == io::ErrorKind::PermissionDenied
            || matches!(error.raw_os_error(), Some(5 | 32 | 33))
    }
    #[cfg(not(windows))]
    {
        let _ = error;
        false
    }
}

fn next_lock_token() -> String {
    static LOCK_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = LOCK_SEQ.fetch_add(1, Ordering::Relaxed);
    format!(
        "{}:{}:{seq:08x}-{}",
        std::process::id(),
        now_millis(),
        super::plan_core::random_hex(8)
    )
}

fn unique_evict_path(lock_path: &Path) -> PathBuf {
    static EVICT_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = EVICT_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut out = lock_path.as_os_str().to_os_string();
    out.push(format!(
        ".evict.{}.{seq:08x}-{}",
        std::process::id(),
        super::plan_core::random_hex(8)
    ));
    PathBuf::from(out)
}

fn normalize_workspace_key(workspace: &Path) -> String {
    let resolved = super::path_fence::canonicalize_best_effort(workspace)
        .unwrap_or_else(|_| workspace.to_path_buf());
    let raw = resolved.to_string_lossy();
    if cfg!(windows) {
        let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            format!(r"\\{rest}")
        } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
            rest.to_string()
        } else {
            raw.into_owned()
        };
        let mut normalized = stripped.replace('/', "\\").to_lowercase();
        while normalized.len() > 3 && normalized.ends_with('\\') {
            normalized.pop();
        }
        normalized
    } else {
        raw.into_owned()
    }
}

/// Produce a collision-free sibling temp path: `<target>.<pid>.<seq>.tmp`.
pub fn unique_temp_path(target: &Path) -> PathBuf {
    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut out = target.as_os_str().to_os_string();
    out.push(format!(".{}.{seq}.tmp", std::process::id()));
    PathBuf::from(out)
}

/// Atomically rename `from` to `to`, retrying transient sharing violations on
/// Windows and removing `from` if the final attempt fails.
pub fn rename_with_retry(from: &Path, to: &Path) -> Result<(), String> {
    let delays: &[u64] = if cfg!(windows) {
        &[20, 40, 80, 160]
    } else {
        &[]
    };
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error) => {
                if !is_windows_transient_io_error(&error) {
                    let _ = fs::remove_file(from);
                    return Err(format!("rename {}: {error}", to.display()));
                }
                let Some(delay) = delays.get(attempt) else {
                    let _ = fs::remove_file(from);
                    return Err(format!("rename {}: {error}", to.display()));
                };
                thread::sleep(Duration::from_millis(*delay));
                attempt += 1;
            }
        }
    }
}

/// Atomically write raw bytes to `file` via a unique sibling temp file.
///
/// Rejects an existing symlink target before touching disk and ensures parent
/// directories exist.
pub fn write_bytes_atomic(file: &Path, bytes: &[u8]) -> Result<(), String> {
    super::path_fence::reject_symlink_target(file)?;
    if let Some(parent) = file.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("mkdir {}: {error}", parent.display()))?;
        }
    }
    let tmp = unique_temp_path(file);
    let mut handle = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|error| format!("write {}: {error}", tmp.display()))?;
    if let Err(error) = handle.write_all(bytes) {
        drop(handle);
        let _ = fs::remove_file(&tmp);
        return Err(format!("write {}: {error}", tmp.display()));
    }
    drop(handle);
    rename_with_retry(&tmp, file)
}

/// Pretty-print `value` as JSON with a trailing newline and write atomically.
pub fn write_json_atomic(file: &Path, value: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value)
        .map_err(|error| format!("json encode failed: {error}"))?;
    write_bytes_atomic(file, format!("{text}\n").as_bytes())
}

/// Return a shared in-process `Mutex` scoped to `(domain, workspace, key)`.
pub fn scoped_lock(domain: &str, workspace: &Path, key: &str) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let table = LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let composite = format!("{domain}\0{}\0{key}", normalize_workspace_key(workspace));
    let mut guard = table.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() > 256 {
        guard.retain(|_, v| Arc::strong_count(v) > 1);
    }
    guard
        .entry(composite)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

/// RAII cross-process lockfile guard backed by atomic `create_new` creation.
///
/// Writes `{"pid":<pid>,"createdAt":<ms>,"token":"<owner_token>"}\n` and closes
/// the file handle immediately so Windows never hits sharing violations during
/// stale-lock eviction. Dropping the guard only removes the lockfile if its
/// owner token still matches.
#[derive(Debug)]
pub struct CrossProcessLock {
    path: PathBuf,
    token: String,
}

impl CrossProcessLock {
    pub fn acquire(lock_path: &Path) -> Result<Self, String> {
        Self::acquire_with(lock_path, DEFAULT_LOCK_TIMEOUT, DEFAULT_STALE_AFTER)
    }

    pub fn acquire_with(
        lock_path: &Path,
        timeout: Duration,
        stale_after: Duration,
    ) -> Result<Self, String> {
        super::path_fence::reject_symlink_target(lock_path)?;
        if let Some(parent) = lock_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("mkdir {}: {error}", parent.display()))?;
            }
        }
        let start = Instant::now();
        let mut backoff_ms: u64 = 10;
        let token = next_lock_token();
        loop {
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(lock_path)
            {
                Ok(mut file) => {
                    let payload = format!(
                        "{{\"pid\":{},\"createdAt\":{},\"token\":\"{}\"}}\n",
                        std::process::id(),
                        now_millis(),
                        token
                    );
                    if let Err(error) = file.write_all(payload.as_bytes()) {
                        drop(file);
                        let _ = fs::remove_file(lock_path);
                        return Err(format!("write lock {}: {error}", lock_path.display()));
                    }
                    // Close immediately so stale-lock eviction never collides with an open handle.
                    drop(file);
                    return Ok(Self {
                        path: lock_path.to_path_buf(),
                        token,
                    });
                }
                Err(error)
                    if error.kind() == io::ErrorKind::AlreadyExists
                        || is_windows_transient_io_error(&error) =>
                {
                    let mut evicted = false;
                    if error.kind() == io::ErrorKind::AlreadyExists {
                        match fs::symlink_metadata(lock_path) {
                            Ok(meta) => {
                                if meta.file_type().is_symlink() {
                                    return Err(format!(
                                        "refusing to write through symlink: {}",
                                        lock_path.display()
                                    ));
                                }
                                if let Ok(modified) = meta.modified() {
                                    if let Ok(age) = SystemTime::now().duration_since(modified) {
                                        if age > stale_after {
                                            let evict_path = unique_evict_path(lock_path);
                                            match fs::rename(lock_path, &evict_path) {
                                                Ok(()) => {
                                                    let _ = fs::remove_file(&evict_path);
                                                    evicted = true;
                                                }
                                                Err(rn_err)
                                                    if rn_err.kind() == io::ErrorKind::NotFound =>
                                                {
                                                    evicted = true;
                                                }
                                                Err(_) => {}
                                            }
                                        }
                                    }
                                }
                            }
                            Err(meta_err) if meta_err.kind() == io::ErrorKind::NotFound => {
                                evicted = true;
                            }
                            Err(_) => {}
                        }
                    }
                    let elapsed = start.elapsed();
                    if elapsed >= timeout {
                        return Err(format!("lock timeout acquiring {}", lock_path.display()));
                    }
                    if evicted {
                        continue;
                    }
                    let remaining = timeout - elapsed;
                    let jitter = (now_millis() as u64) % 8;
                    let wait_ms = (backoff_ms + jitter).min(40);
                    thread::sleep(Duration::from_millis(wait_ms).min(remaining));
                    backoff_ms = (backoff_ms + 10).min(40);
                }
                Err(error) => {
                    return Err(format!("lock {}: {error}", lock_path.display()));
                }
            }
        }
    }
}

impl Drop for CrossProcessLock {
    fn drop(&mut self) {
        let mut raw = String::new();
        let Ok(mut file) = fs::File::open(&self.path) else {
            return;
        };
        if file.read_to_string(&mut raw).is_err() {
            return;
        }
        drop(file);
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            return;
        };
        if parsed.get("token").and_then(Value::as_str) == Some(self.token.as_str()) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::mpsc;

    fn temp_dir(tag: &str) -> PathBuf {
        static TEST_SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "waw-file-atomic-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unique_temp_path_produces_distinct_sibling_paths() {
        let target = Path::new("dir/state.json");
        let a = unique_temp_path(target);
        let b = unique_temp_path(target);
        let pid_marker = format!(".{}.", std::process::id());

        assert_ne!(a, b);
        let a_str = a.to_string_lossy();
        let b_str = b.to_string_lossy();
        assert!(a_str.starts_with("dir/state.json") && a_str.contains(&pid_marker));
        assert!(b_str.starts_with("dir/state.json") && b_str.contains(&pid_marker));
        assert!(a_str.ends_with(".tmp"));
        assert!(b_str.ends_with(".tmp"));
    }

    #[test]
    fn write_bytes_and_json_atomic_leave_no_tmp_files() {
        let root = temp_dir("atomic-write");
        let raw_target = root.join("nested").join("bytes.bin");
        write_bytes_atomic(&raw_target, b"hello world").unwrap();
        assert_eq!(fs::read(&raw_target).unwrap(), b"hello world");

        let json_target = root.join("nested").join("doc.json");
        write_json_atomic(&json_target, &json!({ "ok": true, "n": 42 })).unwrap();
        let written = fs::read_to_string(&json_target).unwrap();
        assert!(written.ends_with('\n'));
        let parsed: Value = serde_json::from_str(&written).unwrap();
        assert_eq!(parsed, json!({ "ok": true, "n": 42 }));

        // Overwrite cleanly and verify no stray .tmp files exist.
        write_bytes_atomic(&raw_target, b"updated").unwrap();
        assert_eq!(fs::read(&raw_target).unwrap(), b"updated");

        let leftovers: Vec<_> = fs::read_dir(root.join("nested"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().and_then(|e| e.to_str()) == Some("tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn write_bytes_atomic_refuses_symlink_target() {
        let root = temp_dir("symlink");
        let target = root.join("real.txt");
        let link = root.join("link.txt");
        fs::write(&target, b"original").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&target, &link).unwrap();
        }
        #[cfg(windows)]
        {
            if let Err(err) = std::os::windows::fs::symlink_file(&target, &link) {
                // Skip only when the Windows host denies symlink creation (ERROR_PRIVILEGE_NOT_HELD).
                if err.raw_os_error() == Some(1314) {
                    let _ = fs::remove_dir_all(&root);
                    return;
                }
                panic!("failed to create symlink for test: {err}");
            }
        }

        let err = write_bytes_atomic(&link, b"tampered").unwrap_err();
        assert!(err.contains("symlink"), "unexpected error: {err}");
        assert_eq!(fs::read(&target).unwrap(), b"original");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scoped_lock_shares_mutex_per_domain_workspace_and_key() {
        let ws = Path::new("/tmp/ws-a");
        let ws_b = Path::new("/tmp/ws-b");
        let a1 = scoped_lock("plan", ws, "s1");
        let a2 = scoped_lock("plan", ws, "s1");
        let other_domain = scoped_lock("spec", ws, "s1");
        let other_ws = scoped_lock("plan", ws_b, "s1");
        let other_key = scoped_lock("plan", ws, "s2");

        assert!(Arc::ptr_eq(&a1, &a2));
        assert!(!Arc::ptr_eq(&a1, &other_domain));
        assert!(!Arc::ptr_eq(&a1, &other_ws));
        assert!(!Arc::ptr_eq(&a1, &other_key));
    }

    #[test]
    fn cross_process_lock_waits_for_release_and_drops_lockfile() {
        let root = temp_dir("lock-wait");
        let lock_path = root.join("locks").join("s1.lock");

        let guard = CrossProcessLock::acquire(&lock_path).unwrap();
        assert!(lock_path.is_file());
        let body: Value =
            serde_json::from_str(&fs::read_to_string(&lock_path).unwrap()).unwrap();
        assert_eq!(body["pid"], json!(std::process::id()));
        assert!(body["createdAt"].as_u64().is_some());

        let (acquired_tx, acquired_rx) = mpsc::channel();
        let path_clone = lock_path.clone();
        let handle = thread::spawn(move || {
            let started = Instant::now();
            let guard2 = CrossProcessLock::acquire_with(
                &path_clone,
                Duration::from_secs(2),
                Duration::from_secs(30),
            )
            .unwrap();
            acquired_tx.send(started.elapsed()).unwrap();
            drop(guard2);
        });

        // Contender must block while the first guard holds the lockfile.
        assert!(acquired_rx.recv_timeout(Duration::from_millis(80)).is_err());

        drop(guard);
        let waited = acquired_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(waited >= Duration::from_millis(60));
        handle.join().unwrap();
        assert!(!lock_path.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_process_lock_evicts_stale_lockfile() {
        let root = temp_dir("lock-stale");
        let lock_path = root.join("stale.lock");
        fs::write(&lock_path, "{\"pid\":999999,\"createdAt\":0}\n").unwrap();
        let old = SystemTime::now() - Duration::from_secs(120);
        OpenOptions::new()
            .write(true)
            .open(&lock_path)
            .unwrap()
            .set_modified(old)
            .unwrap();

        let guard = CrossProcessLock::acquire_with(
            &lock_path,
            Duration::from_millis(500),
            Duration::from_secs(30),
        )
        .unwrap();
        let body: Value =
            serde_json::from_str(&fs::read_to_string(&lock_path).unwrap()).unwrap();
        assert_eq!(body["pid"], json!(std::process::id()));

        drop(guard);
        assert!(!lock_path.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_process_lock_times_out_when_lock_is_fresh() {
        let root = temp_dir("lock-timeout");
        let lock_path = root.join("fresh.lock");
        let _guard = CrossProcessLock::acquire(&lock_path).unwrap();

        let err = CrossProcessLock::acquire_with(
            &lock_path,
            Duration::from_millis(60),
            Duration::from_secs(30),
        )
        .unwrap_err();
        assert!(err.contains("timeout"), "unexpected error: {err}");

        drop(_guard);
        assert!(!lock_path.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_process_lock_drop_does_not_unlink_replaced_lock() {
        let root = temp_dir("lock-owner-token");
        let lock_path = root.join("owned.lock");
        let guard1 = CrossProcessLock::acquire(&lock_path).unwrap();
        let body1: Value =
            serde_json::from_str(&fs::read_to_string(&lock_path).unwrap()).unwrap();
        assert!(body1["token"].as_str().is_some_and(|t| !t.is_empty()));

        // Simulate eviction and replacement by another holder.
        let replacement = json!({
            "pid": 424242,
            "createdAt": 1234567890,
            "token": "other-holder-token"
        });
        fs::write(&lock_path, format!("{replacement}\n")).unwrap();

        drop(guard1);
        assert!(lock_path.exists(), "drop must not delete another holder's lock");
        let remaining: Value =
            serde_json::from_str(&fs::read_to_string(&lock_path).unwrap()).unwrap();
        assert_eq!(remaining["token"], json!("other-holder-token"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_process_lock_stale_eviction_leaves_no_evict_siblings() {
        let root = temp_dir("lock-evict-clean");
        let lock_path = root.join("stale.lock");
        fs::write(
            &lock_path,
            "{\"pid\":999999,\"createdAt\":0,\"token\":\"old\"}\n",
        )
        .unwrap();
        let old = SystemTime::now() - Duration::from_secs(120);
        OpenOptions::new()
            .write(true)
            .open(&lock_path)
            .unwrap()
            .set_modified(old)
            .unwrap();

        let guard = CrossProcessLock::acquire_with(
            &lock_path,
            Duration::from_millis(500),
            Duration::from_secs(30),
        )
        .unwrap();
        let evict_leftovers: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".evict."))
            .collect();
        assert!(
            evict_leftovers.is_empty(),
            "leftover evict files: {evict_leftovers:?}"
        );
        drop(guard);
        assert!(!lock_path.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scoped_lock_normalizes_workspace_variants() {
        let root = temp_dir("scoped-norm");
        let with_dot = root.join(".");
        let a = scoped_lock("plan", &root, "s1");
        let b = scoped_lock("plan", &with_dot, "s1");
        assert!(Arc::ptr_eq(&a, &b));

        #[cfg(windows)]
        {
            let raw = root.to_string_lossy().into_owned();
            let lower_slash = PathBuf::from(format!("{}/", raw.replace('\\', "/").to_lowercase()));
            let upper_verbatim = PathBuf::from(format!(r"\\?\{}", raw.to_uppercase()));
            let c = scoped_lock("plan", &lower_slash, "s1");
            let d = scoped_lock("plan", &upper_verbatim, "s1");
            assert!(Arc::ptr_eq(&a, &c));
            assert!(Arc::ptr_eq(&a, &d));
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_with_retry_fails_fast_on_not_found() {
        let root = temp_dir("rename-not-found");
        let missing = root.join("does-not-exist.tmp");
        let target = root.join("target.json");

        let started = Instant::now();
        let err = rename_with_retry(&missing, &target).unwrap_err();
        assert!(err.contains("rename"), "unexpected error: {err}");
        assert!(
            started.elapsed() < Duration::from_millis(120),
            "expected fail-fast without Windows retry delays, took {:?}",
            started.elapsed()
        );

        let _ = fs::remove_dir_all(&root);
    }
}
