//! The single owner of the `bdy-core` child.
//!
//! The Rust sidecar owns the process; the TS host reaches it through
//! `bdy.rpc`. That is deliberate: a second child would duplicate auth/config
//! state and race the timeline. The protocol and timeout/recycle rules mirror
//! `tui/src/host/bdy/bdy-core.ts` + `bdy-rpc.ts`.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

const MAX_FRAME: usize = 16 << 20;
const TOKEN: &str = "bdy-core-token";

struct Frame {
    id: String,
    ok: bool,
    result: Option<Value>,
    error: Option<String>,
}

struct ChildState {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Frame>,
    next_id: AtomicU64,
}

type Spawner = dyn Fn(&str) -> Result<ChildState, String> + Send + Sync;

pub struct BdyHost {
    state: Mutex<Option<ChildState>>,
    spawner: Arc<Spawner>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BdyRpcParams {
    pub config_dir: String,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub recycle_on_timeout: bool,
}

impl BdyHost {
    pub fn new() -> Self {
        Self::with_spawner(spawn)
    }

    /// Test seam: inject the child launcher so lifecycle tests can use a
    /// cross-platform stub (Node script) without building bdy-core.
    fn with_spawner<F>(spawner: F) -> Self
    where
        F: Fn(&str) -> Result<ChildState, String> + Send + Sync + 'static,
    {
        Self {
            state: Mutex::new(None),
            spawner: Arc::new(spawner),
        }
    }

    pub fn call(
        &self,
        config_dir: &str,
        method: &str,
        params: Option<Value>,
        timeout_ms: u64,
        recycle_on_timeout: bool,
    ) -> Result<Value, String> {
        let mut guard = self.state.lock().map_err(|_| "bdy host poisoned")?;
        if guard.is_none() {
            *guard = Some((self.spawner)(config_dir)?);
        }
        let child = guard
            .as_mut()
            .ok_or_else(|| "bdy-core unavailable".to_string())?;
        let id = format!("bdy-{}", child.next_id.fetch_add(1, Ordering::SeqCst));
        let mut request = json!({
            "id": id,
            "method": method,
            "token": TOKEN,
        });
        if let Some(params) = params {
            request["params"] = params;
        }
        if let Err(err) = write_frame(&mut child.stdin, request) {
            stop_child(guard.take());
            return Err(err);
        }
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                if recycle_on_timeout {
                    stop_child(guard.take());
                }
                return Err(format!("__bdy_timeout__:{timeout_ms}"));
            }
            match child.rx.recv_timeout(remaining) {
                Ok(frame) if frame.id != id => continue,
                Ok(frame) => {
                    if !frame.ok {
                        return Err(frame.error.unwrap_or_else(|| format!("{method} failed")));
                    }
                    return Ok(frame.result.unwrap_or(Value::Null));
                }
                Err(RecvTimeoutError::Timeout) => {
                    if recycle_on_timeout {
                        stop_child(guard.take());
                    }
                    return Err(format!("__bdy_timeout__:{timeout_ms}"));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    // The child closed stdout (crash or exit); reap it so the
                    // next call starts a fresh process instead of a zombie.
                    stop_child(guard.take());
                    return Err("bdy-core stdout ended".to_string());
                }
            }
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.state.lock() {
            stop_child(guard.take());
        }
    }

    pub fn shutdown(&self) {
        self.stop();
    }
}

impl Drop for BdyHost {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn(config_dir: &str) -> Result<ChildState, String> {
    let binary = resolve_binary().ok_or_else(|| {
        "bdy-core 未构建，先跑 pnpm build:bdy-core（或设置 BDY_CORE_BIN）".to_string()
    })?;
    let ext = binary
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase());
    let command = if matches!(ext.as_deref(), Some("mjs" | "js" | "cjs")) {
        let mut cmd = Command::new("node");
        cmd.arg(&binary);
        cmd
    } else {
        Command::new(&binary)
    };
    spawn_command(command, config_dir)
}

fn spawn_command(mut command: Command, config_dir: &str) -> Result<ChildState, String> {
    let config_home = Path::new(config_dir).join("bdy");
    std::fs::create_dir_all(&config_home).map_err(|err| err.to_string())?;
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("BDY_CONFIG_HOME", &config_home);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: the stub/tests must never flash a console popup.
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .spawn()
        .map_err(|err| format!("bdy-core 启动失败：{err}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "bdy-core stdin unavailable".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "bdy-core stdout unavailable".to_string())?;
    if let Some(stderr) = child.stderr.take() {
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let text = line.trim();
                if !text.is_empty() {
                    eprintln!("bdy-core: {}", text.chars().take(300).collect::<String>());
                }
            }
        });
    }
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || read_frames(stdout, tx));
    Ok(ChildState {
        child,
        stdin,
        rx,
        next_id: AtomicU64::new(1),
    })
}

fn stop_child(state: Option<ChildState>) {
    let Some(mut state) = state else { return };
    let _ = state.child.kill();
    let _ = state.child.wait();
}

fn write_frame(stdin: &mut ChildStdin, payload: Value) -> Result<(), String> {
    let body = serde_json::to_vec(&payload).map_err(|err| err.to_string())?;
    if body.len() > MAX_FRAME {
        return Err("bdy 帧过大（上限 16 MiB）".to_string());
    }
    let mut header = [0u8; 4];
    header.copy_from_slice(&(body.len() as u32).to_be_bytes());
    stdin.write_all(&header).map_err(|err| err.to_string())?;
    stdin.write_all(&body).map_err(|err| err.to_string())?;
    stdin.flush().map_err(|err| err.to_string())
}

fn read_frames(mut stdout: std::process::ChildStdout, tx: mpsc::Sender<Frame>) {
    loop {
        let mut header = [0u8; 4];
        if stdout.read_exact(&mut header).is_err() {
            return;
        }
        let size = u32::from_be_bytes(header) as usize;
        if size == 0 || size > MAX_FRAME {
            return;
        }
        let mut body = vec![0u8; size];
        if stdout.read_exact(&mut body).is_err() {
            return;
        }
        let Ok(value) = serde_json::from_slice::<Value>(&body) else {
            continue;
        };
        let Some(id) = value.get("id").and_then(Value::as_str) else {
            continue;
        };
        let frame = Frame {
            id: id.to_string(),
            ok: value.get("ok").and_then(Value::as_bool).unwrap_or(false),
            result: value.get("result").cloned(),
            error: value
                .get("error")
                .and_then(Value::as_str)
                .map(ToString::to_string),
        };
        if tx.send(frame).is_err() {
            return;
        }
    }
}

fn resolve_binary() -> Option<PathBuf> {
    let from_env = std::env::var("BDY_CORE_BIN").ok();
    if let Some(path) = from_env.filter(|path| Path::new(path).exists()) {
        return Some(PathBuf::from(path));
    }
    bdy_candidates().into_iter().find(|path| path.exists())
}

pub fn available() -> bool {
    resolve_binary().is_some()
}

pub fn unavailable_reason() -> String {
    if available() {
        return String::new();
    }
    let how = if cfg!(windows) {
        "pnpm build:bdy-core:win"
    } else {
        "pnpm build:bdy-core"
    };
    format!("bdy-core 未构建，先跑 {how}（或设置 BDY_CORE_BIN）")
}

fn bdy_candidates() -> Vec<PathBuf> {
    let name = if cfg!(windows) {
        "bdy-core.exe"
    } else {
        "bdy-core"
    };
    let Some(cwd) = std::env::current_dir().ok() else {
        return Vec::new();
    };
    let mut candidates = vec![
        cwd.join("..")
            .join("native")
            .join("bdy-core")
            .join("dist")
            .join(name),
        cwd.join("native").join("bdy-core").join("dist").join(name),
        cwd.join("..")
            .join("..")
            .join("native")
            .join("bdy-core")
            .join("dist")
            .join(name),
        cwd.join("native").join("bdy-core").join(name),
    ];
    if let Ok(extras) = std::env::var("WAW_EXTRAS_DIR") {
        candidates.push(PathBuf::from(extras).join("bin").join(name));
    } else if let Some(home) = std::env::var("HOME")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| {
            std::env::var("USERPROFILE")
                .ok()
                .filter(|v| !v.trim().is_empty())
        })
    {
        candidates.push(
            PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("waw")
                .join("extras")
                .join("bin")
                .join(name),
        );
    }
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT_TEMP: AtomicU32 = AtomicU32::new(1);

    /// Cross-platform fake `bdy-core`: a Node script speaking the 4-byte
    /// big-endian length-prefixed JSON frame protocol on stdin/stdout.
    const FAKE_SCRIPT: &str = r#"
let buf = Buffer.alloc(0)
function send(frame) {
  const body = Buffer.from(JSON.stringify(frame), 'utf8')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length, 0)
  process.stdout.write(Buffer.concat([header, body]))
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  for (;;) {
    if (buf.length < 4) return
    const size = buf.readUInt32BE(0)
    if (size <= 0 || size > 16 * 1024 * 1024) return
    if (buf.length < 4 + size) return
    const body = buf.subarray(4, 4 + size)
    buf = buf.subarray(4 + size)
    let request
    try { request = JSON.parse(body.toString('utf8')) } catch { continue }
    if (request.method === 'hang') continue
    if (request.method === 'crash') process.exit(0)
    if (request.method === 'error') { send({ id: request.id, ok: false, error: 'boom' }); continue }
    send({
      id: request.id,
      ok: true,
      result: {
        pid: process.pid,
        method: request.method,
        token: request.token,
        configHome: process.env.BDY_CONFIG_HOME || null,
      },
    })
  }
})
process.stdin.on('end', () => process.exit(0))
"#;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "waw-bdy-host-{}-{}-{}",
            std::process::id(),
            tag,
            NEXT_TEMP.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp root");
        dir
    }

    fn node_bin() -> String {
        std::env::var("WAW_NODE_BIN")
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "node".to_string())
    }

    fn fake_script(root: &Path) -> PathBuf {
        let script = root.join("fake_bdy.mjs");
        fs::write(&script, FAKE_SCRIPT).expect("write fake bdy-core");
        script
    }

    fn fake_host(script: PathBuf) -> BdyHost {
        BdyHost::with_spawner(move |config_dir| {
            let mut command = Command::new(node_bin());
            command.arg(&script);
            spawn_command(command, config_dir)
        })
    }

    fn pid_of(value: &Value) -> u64 {
        value
            .get("pid")
            .and_then(Value::as_u64)
            .expect("fake result carries process pid")
    }

    #[test]
    fn spawns_round_trips_frames_and_reports_business_errors() {
        let root = temp_root("roundtrip");
        let host = fake_host(fake_script(&root));
        let config_dir = root.join("config");
        let config_str = config_dir.to_str().expect("utf8 config dir");

        let ping = host
            .call(config_str, "ping", Some(json!({ "n": 1 })), 5_000, false)
            .expect("ping result");
        assert_eq!(ping["method"], json!("ping"));
        assert_eq!(ping["token"], json!(TOKEN));
        assert!(pid_of(&ping) > 0);
        let home = ping["configHome"].as_str().expect("configHome");
        assert!(home.ends_with("bdy"), "configHome={home}");
        assert!(config_dir.join("bdy").is_dir());

        let again = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("second ping");
        assert_eq!(pid_of(&again), pid_of(&ping), "a live child is reused");

        let err = host
            .call(config_str, "error", None, 5_000, false)
            .expect_err("business error frame");
        assert_eq!(err, "boom");

        drop(host);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn timeout_without_recycle_keeps_same_child() {
        let root = temp_root("timeout-keep");
        let host = fake_host(fake_script(&root));
        let config_dir = root.join("config");
        let config_str = config_dir.to_str().expect("utf8 config dir");

        let before = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("initial ping");
        let timeout = host
            .call(config_str, "hang", None, 120, false)
            .expect_err("hung call times out");
        assert_eq!(timeout, "__bdy_timeout__:120");
        let after = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("second ping");
        assert_eq!(
            pid_of(&after),
            pid_of(&before),
            "recycle=false keeps the child"
        );

        drop(host);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn timeout_with_recycle_kills_and_restarts_the_child() {
        let root = temp_root("timeout-recycle");
        let host = fake_host(fake_script(&root));
        let config_dir = root.join("config");
        let config_str = config_dir.to_str().expect("utf8 config dir");

        let before = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("initial ping");
        let timeout = host
            .call(config_str, "hang", None, 120, true)
            .expect_err("hung call times out");
        assert_eq!(timeout, "__bdy_timeout__:120");
        let after = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("restarted ping");
        assert_ne!(
            pid_of(&after),
            pid_of(&before),
            "recycle=true replaces the child"
        );

        drop(host);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stdout_end_is_reported_and_the_next_call_restarts() {
        let root = temp_root("crash");
        let host = fake_host(fake_script(&root));
        let config_dir = root.join("config");
        let config_str = config_dir.to_str().expect("utf8 config dir");

        let before = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("initial ping");
        let err = host
            .call(config_str, "crash", None, 5_000, false)
            .expect_err("crashing child ends stdout");
        assert_eq!(err, "bdy-core stdout ended");
        let after = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("restarted ping");
        assert_ne!(
            pid_of(&after),
            pid_of(&before),
            "a crashed child is respawned"
        );

        drop(host);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stop_terminates_the_child_and_spawn_failures_are_returned() {
        let root = temp_root("stop");
        let host = fake_host(fake_script(&root));
        let config_dir = root.join("config");
        let config_str = config_dir.to_str().expect("utf8 config dir");

        let before = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("initial ping");
        host.stop();
        host.stop();
        let after = host
            .call(config_str, "ping", None, 5_000, false)
            .expect("ping after stop");
        assert_ne!(pid_of(&after), pid_of(&before));
        drop(host);
        let _ = fs::remove_dir_all(&root);

        let failing = BdyHost::with_spawner(|_| Err("simulated spawn failure".to_string()));
        let err = failing
            .call("/tmp/unused", "ping", None, 5_000, false)
            .expect_err("spawn failure surfaces");
        assert_eq!(err, "simulated spawn failure");
    }
}
