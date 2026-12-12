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
use std::sync::Mutex;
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

pub struct BdyHost {
    state: Mutex<Option<ChildState>>,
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
        Self {
            state: Mutex::new(None),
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
            *guard = Some(spawn(config_dir)?);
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
                    *guard = None;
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

fn spawn(config_dir: &str) -> Result<ChildState, String> {
    let binary = resolve_binary().ok_or_else(|| {
        "bdy-core 未构建，先跑 pnpm build:bdy-core（或设置 BDY_CORE_BIN）".to_string()
    })?;
    let config_home = Path::new(config_dir).join("bdy");
    std::fs::create_dir_all(&config_home).map_err(|err| err.to_string())?;
    let mut child = Command::new(&binary)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("BDY_CONFIG_HOME", &config_home)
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
    } else if let Ok(home) = std::env::var("HOME") {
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
