/**
 * Best-effort TUI-host supervisor for the desktop shell.
 *
 * The host is a Node process (`pnpm --filter @waw/tui host`) rather than a
 * bundled sidecar, so the desktop can only start it when it can find this
 * repository. Resolution order:
 *
 *   1. `WAW_REPO_ROOT`
 *   2. `~/.config/waw/desktop.json` → `{ "repoRoot": "/path/to/web-agent" }`
 *   3. the compile-time repository path (the local build tree)
 *   4. walking up from the executable (dev build under `target/release`)
 *
 * If the host is already listening, nothing is spawned. A child we started is
 * killed on exit; a host the user started is left alone.
 */
use std::fs::{self, File, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

const HOST_ADDR: ([u8; 4], u16) = ([127, 0, 0, 1], 5191);
const START_TIMEOUT: Duration = Duration::from_secs(12);

pub struct TuiHostState(pub Mutex<Option<Child>>);

impl Default for TuiHostState {
  fn default() -> Self {
    Self(Mutex::new(None))
  }
}

fn listening() -> bool {
  let addr = SocketAddr::from(HOST_ADDR);
  TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok()
}

fn is_repo(path: &Path) -> bool {
  path.join("pnpm-workspace.yaml").is_file() && path.join("tui/package.json").is_file()
}

fn config_repo_root() -> Option<PathBuf> {
  let raw = fs::read_to_string(dirs::config_dir()?.join("waw/desktop.json")).ok()?;
  let json: serde_json::Value = serde_json::from_str(&raw).ok()?;
  let root = json.get("repoRoot")?.as_str()?;
  let path = PathBuf::from(root);
  is_repo(&path).then_some(path)
}

fn compile_time_repo_root() -> Option<PathBuf> {
  // CARGO_MANIFEST_DIR = <repo>/desktop/agent-desktop/src-tauri during build.
  let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
  let root = path.ancestors().nth(3)?.to_path_buf();
  is_repo(&root).then_some(root)
}

fn executable_repo_root() -> Option<PathBuf> {
  let exe = std::env::current_exe().ok()?;
  exe
    .ancestors()
    .find(|candidate| is_repo(candidate))
    .map(Path::to_path_buf)
}

fn repo_root() -> Option<PathBuf> {
  if let Some(raw) = std::env::var_os("WAW_REPO_ROOT") {
    let path = PathBuf::from(raw);
    if is_repo(&path) {
      return Some(path);
    }
  }
  config_repo_root()
    .or_else(compile_time_repo_root)
    .or_else(executable_repo_root)
}

fn log_file() -> Option<File> {
  let dir = dirs::state_dir()
    .or_else(dirs::data_local_dir)?
    .join("waw");
  fs::create_dir_all(&dir).ok()?;
  OpenOptions::new()
    .create(true)
    .append(true)
    .open(dir.join("tui-host.log"))
    .ok()
}

fn find_pnpm() -> PathBuf {
  if let Some(home) = dirs::home_dir() {
    let candidates: &[&str] = if cfg!(windows) {
      &[r"AppData\Roaming\npm\pnpm.cmd", r"AppData\Local\pnpm\pnpm.exe"]
    } else {
      &[
        ".npm-global/bin/pnpm",
        ".local/share/pnpm/pnpm",
        ".local/bin/pnpm",
      ]
    };
    for rel in candidates {
      let path = home.join(rel);
      if path.is_file() {
        return path;
      }
    }
  }
  PathBuf::from(if cfg!(windows) { "pnpm.cmd" } else { "pnpm" })
}

fn find_node() -> PathBuf {
  if let Some(home) = dirs::home_dir() {
    for rel in [".local/bin/node", ".nvm/versions/node/current/bin/node"] {
      let path = home.join(rel);
      if path.is_file() {
        return path;
      }
    }
  }
  PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" })
}

fn spawn_host(root: &Path) -> std::io::Result<Child> {
  // Run the host as a SINGLE Node process. The tsx CLI re-spawns a child
  // node process, so killing the CLI leaves the real host orphaned. Using
  // tsx's preflight/loader hooks keeps the host in the process we own.
  let preflight = root.join("tui/node_modules/tsx/dist/preflight.cjs");
  let loader = root.join("tui/node_modules/tsx/dist/loader.mjs");
  let mut command = if preflight.is_file() && loader.is_file() {
    let loader_path = loader.to_string_lossy().replace('\\', "/");
    let loader_url = if loader_path.starts_with('/') {
      format!("file://{loader_path}")
    } else {
      format!("file:///{loader_path}")
    };
    let mut command = Command::new(find_node());
    command
      .arg("--require")
      .arg(preflight)
      .arg("--import")
      .arg(loader_url)
      .arg("src/host/http-host.ts")
      .current_dir(root.join("tui"));
    command
  } else {
    let tsx = root.join("tui/node_modules/tsx/dist/cli.mjs");
    if tsx.is_file() {
      let mut command = Command::new(find_node());
      command
        .arg(tsx)
        .arg("src/host/http-host.ts")
        .current_dir(root.join("tui"));
      command
    } else {
      let mut command = Command::new(find_pnpm());
      command
        .args(["--filter", "@waw/tui", "host"])
        .current_dir(root);
      command
    }
  };
  command
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
  if let Some(file) = log_file() {
    if let Ok(err) = file.try_clone() {
      command.stdout(Stdio::from(file)).stderr(Stdio::from(err));
    }
  }
  command.spawn()
}

/** Spawn the host if needed and wait until it answers on :5191 (bounded). */
pub fn ensure_running(app: &AppHandle) {
  if listening() {
    return;
  }
  let Some(root) = repo_root() else {
    eprintln!("[tui-host] repo root not found; set WAW_REPO_ROOT");
    return;
  };

  let mut child = match spawn_host(&root) {
    Ok(child) => child,
    Err(err) => {
      eprintln!("[tui-host] spawn failed: {err}");
      return;
    }
  };

  let deadline = Instant::now() + START_TIMEOUT;
  while Instant::now() < deadline {
    if listening() {
      if let Some(state) = app.try_state::<TuiHostState>() {
        if let Ok(mut slot) = state.0.lock() {
          *slot = Some(child);
        }
      }
      return;
    }
    // A missing tsx/Node exits immediately; don't make the window wait the
    // full timeout for a process that is already gone.
    if let Ok(Some(status)) = child.try_wait() {
      eprintln!("[tui-host] exited before listening: {status}");
      return;
    }
    std::thread::sleep(Duration::from_millis(150));
  }
  eprintln!("[tui-host] did not answer within {:?}", START_TIMEOUT);
  // Still alive but slow: keep the handle so quitting the app reaps it.
  if child.try_wait().ok().flatten().is_none() {
    if let Some(state) = app.try_state::<TuiHostState>() {
      if let Ok(mut slot) = state.0.lock() {
        *slot = Some(child);
      }
    }
  }
}

/** Kill only the child this process started. */
pub fn stop(app: &AppHandle) {
  let Some(state) = app.try_state::<TuiHostState>() else {
    return;
  };
  let Ok(mut slot) = state.0.lock() else {
    return;
  };
  if let Some(mut child) = slot.take() {
    let _ = child.kill();
    let _ = child.wait();
  }
}
