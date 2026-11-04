/**
 * TUI-host supervisor for the desktop shell.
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
 * Lifecycle is owned by the app:
 *   - launch: spawn it if :5191 is quiet, otherwise ADOPT the host that is
 *     already there (a leftover from a previous instance, not someone else's
 *     service — the port belongs to this app);
 *   - quit: terminate whatever we own. Adopted hosts are killed by pid,
 *     spawned ones by process group, so a wrapper (pnpm → node) cannot leave
 *     the real host behind.
 */
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

const HOST_PORT: u16 = 5191;
const START_TIMEOUT: Duration = Duration::from_secs(12);
const TERM_GRACE: Duration = Duration::from_millis(1200);

/** What the app owns: a child it spawned, or a pid it adopted on startup. */
pub enum HostHandle {
  Child(Child),
  Pid(u32),
}

pub struct TuiHostState(pub Mutex<Option<HostHandle>>);

impl Default for TuiHostState {
  fn default() -> Self {
    Self(Mutex::new(None))
  }
}

fn addr() -> SocketAddr {
  SocketAddr::from(([127, 0, 0, 1], HOST_PORT))
}

fn listening() -> bool {
  TcpStream::connect_timeout(&addr(), Duration::from_millis(150)).is_ok()
}

/**
 * `/health` answers `{"ok":true,"ready":true,"instance":"<pid>-<ts>"}`. The
 * pid inside `instance` is the host itself (the spawn path keeps it to a
 * single Node process), which is what we need to adopt it.
 */
fn health_pid_at(port: u16) -> Option<u32> {
  let timeout = Duration::from_millis(400);
  let mut stream =
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), timeout).ok()?;
  stream
    .set_read_timeout(Some(Duration::from_millis(800)))
    .ok()?;
  stream
    .write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
    .ok()?;
  let mut raw = String::new();
  // A peer that closes with the request still unread can reset the socket
  // after the body arrived; keep what was read instead of dropping it.
  let _ = stream.read_to_string(&mut raw);
  let body = raw.split_once("\r\n\r\n")?.1;
  let value: serde_json::Value = serde_json::from_str(body).ok()?;
  if value.get("ok")?.as_bool() != Some(true) {
    return None;
  }
  let instance = value.get("instance")?.as_str()?;
  let pid = instance.split('-').next()?.parse::<u32>().ok()?;
  (pid > 1).then_some(pid)
}

fn health_pid() -> Option<u32> {
  health_pid_at(HOST_PORT)
}

/** Only a process running the TUI host is ours to kill. */
#[cfg(target_os = "linux")]
fn is_host_process(pid: u32) -> bool {
  fs::read(format!("/proc/{pid}/cmdline"))
    .map(|raw| String::from_utf8_lossy(&raw).contains("http-host"))
    .unwrap_or(false)
}

#[cfg(not(target_os = "linux"))]
fn is_host_process(_pid: u32) -> bool {
  // Adopting by pid cannot be verified on these targets; leave the process be
  // and only manage children we spawned ourselves.
  false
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
  exe.ancestors()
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
  let dir = dirs::state_dir().or_else(dirs::data_local_dir)?.join("waw");
  fs::create_dir_all(&dir).ok()?;
  OpenOptions::new()
    .create(true)
    .append(true)
    .open(dir.join("tui-host.log"))
    .ok()
}

/** A line in the host log, so lifecycle decisions are visible after the fact. */
fn note(message: &str) {
  let line = format!("[supervisor] {message}\n");
  if let Some(mut file) = log_file() {
    let _ = file.write_all(line.as_bytes());
  }
  eprint!("{line}");
}

fn find_pnpm() -> PathBuf {
  if let Some(home) = dirs::home_dir() {
    let candidates: &[&str] = if cfg!(windows) {
      &[
        r"AppData\Roaming\npm\pnpm.cmd",
        r"AppData\Local\pnpm\pnpm.exe",
      ]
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
  // Its own process group: killing -pid also reaches anything Node spawns,
  // and a wrapper can no longer survive the app.
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
  }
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

fn store(app: &AppHandle, handle: HostHandle) {
  if let Some(state) = app.try_state::<TuiHostState>() {
    if let Ok(mut slot) = state.0.lock() {
      *slot = Some(handle);
    }
  }
}

/**
 * Take ownership of a host that is already listening. It is ours by
 * construction (the port is this app's runtime), but verify the pid first so
 * a recycled pid is never killed.
 */
fn adopt(app: &AppHandle) -> bool {
  let Some(pid) = health_pid() else {
    note("a process holds the port but /health is not ours; leaving it alone");
    return false;
  };
  if !is_host_process(pid) {
    note(&format!(
      "port held by pid {pid}, not a TUI host; leaving it alone"
    ));
    return false;
  }
  note(&format!("adopted running host pid {pid}"));
  store(app, HostHandle::Pid(pid));
  true
}

/** Spawn the host if needed and wait until it answers on its port (bounded). */
pub fn ensure_running(app: &AppHandle) {
  if listening() {
    adopt(app);
    return;
  }
  let Some(root) = repo_root() else {
    note("repo root not found; set WAW_REPO_ROOT");
    return;
  };

  let mut child = match spawn_host(&root) {
    Ok(child) => child,
    Err(err) => {
      note(&format!("spawn failed: {err}"));
      return;
    }
  };
  note(&format!("spawned host pid {}", child.id()));

  let deadline = Instant::now() + START_TIMEOUT;
  while Instant::now() < deadline {
    if listening() {
      store(app, HostHandle::Child(child));
      return;
    }
    // A missing tsx/Node exits immediately; don't make the window wait the
    // full timeout for a process that is already gone.
    if let Ok(Some(status)) = child.try_wait() {
      note(&format!("exited before listening: {status}"));
      return;
    }
    std::thread::sleep(Duration::from_millis(150));
  }
  note(&format!("did not answer within {START_TIMEOUT:?}"));
  // Still alive but slow: keep the handle so quitting the app reaps it.
  if child.try_wait().ok().flatten().is_none() {
    store(app, HostHandle::Child(child));
  }
}

#[cfg(unix)]
fn signal(pid: i32, sig: i32) {
  // Negative pid targets the whole process group led by `pid`. A host adopted
  // from an older instance may not lead its own group; fall back to the pid so
  // adoption still stops it.
  unsafe {
    if libc::kill(-pid, sig) != 0 {
      libc::kill(pid, sig);
    }
  }
}

fn process_alive(pid: u32) -> bool {
  #[cfg(unix)]
  unsafe {
    libc::kill(pid as i32, 0) == 0
  }
  #[cfg(not(unix))]
  {
    let mut cmd = Command::new("tasklist");
    cmd.args(["/FI", &format!("PID eq {pid}"), "/NH"]);
    cmd.output()
      .map(|out| String::from_utf8_lossy(&out.stdout).contains(&pid.to_string()))
      .unwrap_or(true)
  }
}

fn wait_dead(pid: u32, timeout: Duration) -> bool {
  let deadline = Instant::now() + timeout;
  while Instant::now() < deadline {
    if !process_alive(pid) {
      return true;
    }
    std::thread::sleep(Duration::from_millis(40));
  }
  !process_alive(pid)
}

fn terminate_pid(pid: u32) {
  #[cfg(unix)]
  {
    signal(pid as i32, libc::SIGTERM);
    if !wait_dead(pid, TERM_GRACE) {
      signal(pid as i32, libc::SIGKILL);
      let _ = wait_dead(pid, Duration::from_millis(400));
    }
  }
  #[cfg(not(unix))]
  {
    let mut cmd = Command::new("taskkill");
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    let _ = cmd.status();
  }
}

fn terminate_child(mut child: Child) {
  let pid = child.id();
  #[cfg(unix)]
  {
    signal(pid as i32, libc::SIGTERM);
  }
  let _ = child.kill();
  let deadline = Instant::now() + TERM_GRACE;
  while Instant::now() < deadline {
    if let Ok(Some(_)) = child.try_wait() {
      return;
    }
    std::thread::sleep(Duration::from_millis(40));
  }
  #[cfg(unix)]
  {
    signal(pid as i32, libc::SIGKILL);
  }
  let _ = child.kill();
  let _ = child.wait();
}

/** Kill whatever this app owns. Safe to call when it owns nothing. */
pub fn stop(app: &AppHandle) {
  let Some(state) = app.try_state::<TuiHostState>() else {
    return;
  };
  let Ok(mut slot) = state.0.lock() else {
    return;
  };
  match slot.take() {
    Some(HostHandle::Child(child)) => {
      note(&format!("stopping spawned host pid {}", child.id()));
      terminate_child(child);
    }
    Some(HostHandle::Pid(pid)) => {
      note(&format!("stopping adopted host pid {pid}"));
      terminate_pid(pid);
    }
    None => {}
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /** A one-shot HTTP server that writes `body` and then closes. */
  fn serve_once(body: &'static str) -> u16 {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
      for stream in listener.incoming() {
        let Ok(mut stream) = stream else { break };
        let _ = stream.write_all(body.as_bytes());
      }
    });
    port
  }

  #[test]
  fn health_pid_reads_the_instance_field() {
    let port = serve_once(
      "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n\
       {\"ok\":true,\"ready\":true,\"instance\":\"4242-1793794344315\"}",
    );
    assert_eq!(health_pid_at(port), Some(4242));
  }

  #[test]
  fn health_pid_ignores_a_foreign_service() {
    let port = serve_once("HTTP/1.1 200 OK\r\n\r\n{\"ok\":false}");
    assert_eq!(health_pid_at(port), None);
  }

  #[test]
  fn terminate_pid_ends_a_process_group() {
    #[cfg(unix)]
    {
      use std::os::unix::process::CommandExt;
      let mut child = Command::new("sleep")
        .arg("30")
        .process_group(0)
        .spawn()
        .unwrap();
      let pid = child.id();
      terminate_pid(pid);
      let deadline = Instant::now() + Duration::from_secs(2);
      let mut exited = false;
      while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
          exited = true;
          break;
        }
        std::thread::sleep(Duration::from_millis(40));
      }
      assert!(exited, "pid {pid} still alive");
    }
  }
}
