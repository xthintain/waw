/**
 * TUI-host supervisor for the desktop shell.
 *
 * The host is a Node process rather than a bundled sidecar. A self-contained
 * bundle (compiled `dist` + production `node_modules`, installed by
 * `scripts/install-local.sh`) is preferred, so an installed binary keeps
 * working after the repository moves. The source tree is the build-time
 * fallback. Resolution order:
 *
 *   1. `WAW_HOST_BUNDLE`
 *   2. `~/.local/share/waw/host` (the installed bundle)
 *   3. `WAW_REPO_ROOT`
 *   4. `~/.config/waw/desktop.json` → `{ "repoRoot": "/path/to/web-agent" }`
 *   5. the compile-time repository path (the local build tree)
 *   6. walking up from the executable (dev build under `target/release`)
 *
 * Lifecycle is owned by the app:
 *   - launch: spawn it if :5191 is quiet, otherwise ADOPT the host that is
 *     already there (a leftover from a previous instance, not someone else's
 *     service — the port belongs to this app);
 *   - quit: ask the host to dispose in-process (POST /shutdown), then, if it is
 *     still alive, terminate whatever we own: adopted hosts by pid, spawned
 *     ones by process group, so a wrapper (pnpm → node) cannot leave the real
 *     host behind.
 */
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

const DEFAULT_HOST_PORT: u16 = 5191;
/** Must match `tui/src/host/host-identity.ts`. */
const HOST_SERVICE: &str = "tui-host";
const HOST_PROTOCOL: u32 = 1;
const START_TIMEOUT: Duration = Duration::from_secs(12);
const TERM_GRACE: Duration = Duration::from_millis(1200);
/** How often the shell checks that the host it owns is still there. */
const WATCH_INTERVAL: Duration = Duration::from_secs(4);
/** Two quiet checks (~8s) mean the host died, not that it is still booting. */
const WATCH_QUIET_CHECKS: u32 = 2;
/** Never respawn faster than this: a crash loop must not become a fork bomb. */
const WATCH_RETRY: Duration = Duration::from_secs(30);

/** What the app owns: a child it spawned, or a pid it adopted on startup. */
pub enum HostHandle {
  Child(Child),
  Pid(u32),
}

/** Set once the app is quitting, so the watchdog stops resurrecting hosts. */
static QUITTING: AtomicBool = AtomicBool::new(false);

pub fn begin_quit() {
  QUITTING.store(true, Ordering::SeqCst);
}

pub struct TuiHostState {
  pub handle: Mutex<Option<HostHandle>>,
  /**
   * One start at a time. The window no longer waits for the host before it
   * paints, so the frontend's retry loop, the single-instance callback and the
   * tray can all ask for a start at once.
   */
  starting: AtomicBool,
}

impl Default for TuiHostState {
  fn default() -> Self {
    Self {
      handle: Mutex::new(None),
      starting: AtomicBool::new(false),
    }
  }
}

impl TuiHostState {
  fn begin_start(&self) -> bool {
    !self.starting.swap(true, Ordering::SeqCst)
  }

  fn end_start(&self) {
    self.starting.store(false, Ordering::SeqCst);
  }
}

/** `~/.config/waw/desktop.json` is read for both the repo root and the port. */
fn desktop_config() -> Option<serde_json::Value> {
  let raw = fs::read_to_string(dirs::config_dir()?.join("waw/desktop.json")).ok()?;
  serde_json::from_str(&raw).ok()
}

/**
 * The port the shell and the frontend must agree on. `WAW_TUI_HOST_PORT` wins
 * (the browser-dev workflow sets it), then `tuiHostPort` in desktop.json, then
 * the historical 5191.
 */
fn host_port() -> u16 {
  std::env::var("WAW_TUI_HOST_PORT")
    .ok()
    .and_then(|raw| raw.trim().parse::<u16>().ok())
    .filter(|port| *port > 0)
    .or_else(|| {
      desktop_config()?
        .get("tuiHostPort")?
        .as_u64()
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
    })
    .unwrap_or(DEFAULT_HOST_PORT)
}

fn addr() -> SocketAddr {
  SocketAddr::from(([127, 0, 0, 1], host_port()))
}

/** The port the frontend should talk to (exposed as the `tui_host_port` command). */
pub fn port() -> u16 {
  host_port()
}

fn listening() -> bool {
  TcpStream::connect_timeout(&addr(), Duration::from_millis(150)).is_ok()
}

struct Health {
  pid: u32,
  service: Option<String>,
  protocol: Option<u32>,
}

/**
 * `/health` answers `{"ok":true,"ready":true,"instance":"<pid>-<ts>",
 * "service":"tui-host","protocol":1,"pid":…}`. The pid inside `instance` is the
 * host itself (the spawn path keeps it to a single Node process), which is what
 * we need to adopt it.
 */
fn health_at(port: u16) -> Option<Health> {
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
  let instance_pid = value
    .get("instance")
    .and_then(|instance| instance.as_str())
    .and_then(|instance| instance.split('-').next())
    .and_then(|pid| pid.parse::<u32>().ok());
  let pid = value
    .get("pid")
    .and_then(|pid| pid.as_u64())
    .and_then(|pid| u32::try_from(pid).ok())
    .or(instance_pid)?;
  if pid <= 1 {
    return None;
  }
  Some(Health {
    pid,
    service: value
      .get("service")
      .and_then(|service| service.as_str())
      .map(str::to_owned),
    protocol: value
      .get("protocol")
      .and_then(|protocol| protocol.as_u64())
      .and_then(|protocol| u32::try_from(protocol).ok()),
  })
}

fn health() -> Option<Health> {
  health_at(host_port())
}

/** Only a process running the TUI host is ours to kill (extra gate on Linux). */
#[cfg(target_os = "linux")]
fn is_host_process(pid: u32) -> bool {
  fs::read(format!("/proc/{pid}/cmdline"))
    .map(|raw| String::from_utf8_lossy(&raw).contains("http-host"))
    .unwrap_or(false)
}

#[cfg(not(target_os = "linux"))]
fn is_host_process(_pid: u32) -> bool {
  // Without /proc the service name in /health is the identity check; an older
  // host that predates it is adopted only on Linux (cmdline gate above).
  true
}

fn is_repo(path: &Path) -> bool {
  path.join("pnpm-workspace.yaml").is_file() && path.join("tui/package.json").is_file()
}

fn config_repo_root() -> Option<PathBuf> {
  let root = desktop_config()?.get("repoRoot")?.as_str()?.to_owned();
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

/**
 * A self-contained host: compiled entry + production `node_modules` + the
 * workspace packages it imports, produced by
 * `desktop/agent-desktop/scripts/pack-tui-host.mjs` and installed by
 * `scripts/install-local.sh`. It is preferred over the source tree so a copied
 * `WAW` binary keeps working after the repo moves or node_modules is cleaned.
 */
fn is_host_bundle(path: &Path) -> bool {
  path.join("package.json").is_file()
    && path.join("dist/host/http-host-entry.js").is_file()
    && path.join("node_modules").is_dir()
}

fn host_bundle() -> Option<PathBuf> {
  if let Some(raw) = std::env::var_os("WAW_HOST_BUNDLE") {
    let path = PathBuf::from(raw);
    if is_host_bundle(&path) {
      return Some(path);
    }
  }
  // `dirs::data_dir()` is the XDG data dir on Linux (where the packaging scripts
  // write) but `%APPDATA%` on Windows, while `scripts/pack-tui-host.mjs` and
  // `install-local.sh`/`install-desktop-win.ps1` write `~/.local/share/waw/host`
  // on every platform. Accept both so a Windows install is found.
  let mut candidates = [
    dirs::data_dir().map(|dir| dir.join("waw/host")),
    dirs::home_dir().map(|home| home.join(".local/share/waw/host")),
  ];
  candidates
    .iter_mut()
    .filter_map(Option::take)
    .find(|path| is_host_bundle(path))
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
  let mut candidates: Vec<PathBuf> = Vec::new();
  if let Some(home) = dirs::home_dir() {
    let rels: &[&str] = if cfg!(windows) {
      &[
        r"AppData\Roaming\nvm\current\node.exe",
        r"scoop\apps\nodejs\current\node.exe",
        r"AppData\Local\Programs\nodejs\node.exe",
      ]
    } else {
      &[".local/bin/node", ".nvm/versions/node/current/bin/node"]
    };
    candidates.extend(rels.iter().map(|rel| home.join(rel)));
  }
  if cfg!(windows) {
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
      if let Some(base) = std::env::var_os(var) {
        candidates.push(PathBuf::from(base).join("nodejs/node.exe"));
      }
    }
  }
  if let Some(found) = candidates.into_iter().find(|path| path.is_file()) {
    return found;
  }
  PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" })
}

/**
 * Spawn without a console window on Windows.
 *
 * The app is a GUI-subsystem process, so CreateProcess hands every console
 * child (node, tasklist, taskkill) a console of its own — that is the black
 * window that popped up on every launch, and the watchdog's `tasklist` poll
 * would flash one every few seconds. CREATE_NO_WINDOW hides the console
 * without touching stdio (the host's output still goes to the log file).
 */
fn quiet(mut command: Command) -> Command {
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
  }
  command
}

/** The single Node process we own: process group, port, stdio and log. */
fn finish_command(mut command: Command) -> std::io::Result<Child> {
  // Its own process group: killing -pid also reaches anything Node spawns,
  // and a wrapper can no longer survive the app.
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
  }
  // Pass the port explicitly: the shell may have picked it from desktop.json,
  // and the host would otherwise fall back to 5191 and listen somewhere the
  // shell never checks.
  command.env("WAW_TUI_HOST_PORT", host_port().to_string());
  command
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
  if let Some(file) = log_file() {
    if let Ok(err) = file.try_clone() {
      command.stdout(Stdio::from(file)).stderr(Stdio::from(err));
    }
  }
  quiet(command).spawn()
}

fn spawn_bundle(bundle: &Path) -> std::io::Result<Child> {
  // Compiled output + real node_modules: plain Node, no tsx, no source tree.
  let mut command = Command::new(find_node());
  command
    .arg("dist/host/http-host-entry.js")
    .current_dir(bundle);
  finish_command(command)
}

fn spawn_host(root: Option<&Path>) -> std::io::Result<Child> {
  if let Some(bundle) = host_bundle() {
    return spawn_bundle(&bundle);
  }
  let Some(root) = root else {
    return Err(std::io::Error::new(
      std::io::ErrorKind::NotFound,
      "host bundle and repo root are both missing",
    ));
  };
  let compiled = root.join("tui/dist/host/http-host-entry.js");
  // A debug build is a developer's checkout: run the sources so an edit takes
  // effect without a rebuild. A release build prefers compiled output, which
  // is what makes a checkout usable without the tsx devDependency.
  if !cfg!(debug_assertions) && compiled.is_file() {
    let mut command = Command::new(find_node());
    command.arg("dist/host/http-host-entry.js").current_dir(root.join("tui"));
    return finish_command(command);
  }
  // Run the host as a SINGLE Node process. The tsx CLI re-spawns a child
  // node process, so killing the CLI leaves the real host orphaned. Using
  // tsx's preflight/loader hooks keeps the host in the process we own.
  let preflight = root.join("tui/node_modules/tsx/dist/preflight.cjs");
  let loader = root.join("tui/node_modules/tsx/dist/loader.mjs");
  let command = if preflight.is_file() && loader.is_file() {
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
      .arg("src/host/http-host-entry.ts")
      .current_dir(root.join("tui"));
    command
  } else {
    let tsx = root.join("tui/node_modules/tsx/dist/cli.mjs");
    if tsx.is_file() {
      let mut command = Command::new(find_node());
      command
        .arg(tsx)
        .arg("src/host/http-host-entry.ts")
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
  finish_command(command)
}

enum StoreOutcome {
  Stored,
  /// The slot already held a handle; it was replaced and must be terminated.
  Replaced(HostHandle),
  /// `only_if_empty` was set and the slot was occupied; the caller keeps it.
  Occupied(HostHandle),
  /// The app is quitting; the handle was not stored and must be terminated.
  Quit(HostHandle),
}

/// Decide whether a handle may take the slot. The quit check and the write
/// happen under the same lock `stop()` takes, so a store that races a quit is
/// either taken by `stop` or refused here — never written after it.
fn store_locked(
  slot: &mut Option<HostHandle>,
  handle: HostHandle,
  quitting: bool,
  only_if_empty: bool,
) -> StoreOutcome {
  if quitting {
    return StoreOutcome::Quit(handle);
  }
  if only_if_empty && slot.is_some() {
    return StoreOutcome::Occupied(handle);
  }
  match slot.replace(handle) {
    Some(previous) => StoreOutcome::Replaced(previous),
    None => StoreOutcome::Stored,
  }
}

fn store(app: &AppHandle, handle: HostHandle, only_if_empty: bool) -> StoreOutcome {
  let Some(state) = app.try_state::<TuiHostState>() else {
    return StoreOutcome::Quit(handle);
  };
  let Ok(mut slot) = state.handle.lock() else {
    return StoreOutcome::Quit(handle);
  };
  let quitting = QUITTING.load(Ordering::SeqCst);
  store_locked(&mut slot, handle, quitting, only_if_empty)
}

/// Store a handle, then terminate whatever must not stay alive: the handle a
/// newer child replaced, or the child itself when the app is quitting.
fn keep_or_terminate(app: &AppHandle, handle: HostHandle) {
  match store(app, handle, false) {
    StoreOutcome::Stored => {}
    StoreOutcome::Replaced(previous) => terminate_handle(previous),
    StoreOutcome::Occupied(handle) | StoreOutcome::Quit(handle) => terminate_handle(handle),
  }
}

fn terminate_handle(handle: HostHandle) {
  match handle {
    HostHandle::Child(child) => terminate_child(child),
    HostHandle::Pid(pid) => terminate_pid(pid),
  }
}

/**
 * Take ownership of a host that is already listening. The service name in
 * `/health` is checked on every target; on Linux the process cmdline must also
 * name the host, so a recycled pid or a look-alike service is never killed.
 */
fn adopt(app: &AppHandle) -> bool {
  let Some(health) = health() else {
    note("a process holds the port but /health is not ours; leaving it alone");
    return false;
  };
  let named_ours = health.service.as_deref() == Some(HOST_SERVICE);
  if !named_ours {
    note(&format!(
      "port held by pid {}, /health does not name a TUI host; leaving it alone",
      health.pid
    ));
    return false;
  }
  if !is_host_process(health.pid) {
    note(&format!(
      "port held by pid {}, not a TUI host process; leaving it alone",
      health.pid
    ));
    return false;
  }
  if health.protocol != Some(HOST_PROTOCOL) {
    note(&format!(
      "adopting host pid {} with protocol {:?} (this shell speaks {HOST_PROTOCOL})",
      health.pid, health.protocol
    ));
  }
  match store(app, HostHandle::Pid(health.pid), true) {
    StoreOutcome::Stored => {
      note(&format!("adopted running host pid {}", health.pid));
      true
    }
    StoreOutcome::Quit(handle) => {
      // `stop` already ran and saw an empty slot; this host is the one it
      // would have owned, so do not leave it behind.
      terminate_handle(handle);
      false
    }
    StoreOutcome::Replaced(_) | StoreOutcome::Occupied(_) => false,
  }
}

/** Spawn the host if needed and wait until it answers on its port (bounded). */
pub fn ensure_running(app: &AppHandle) {
  let Some(state) = app.try_state::<TuiHostState>() else {
    return;
  };
  // Overlapping starts would race to store a handle; the loser's child could
  // be the one holding the port while the winner records a dead one.
  if !state.begin_start() {
    return;
  }
  let _guard = StartGuard(&state);

  if QUITTING.load(Ordering::SeqCst) {
    return;
  }
  // A handle left by a previous slow start must not keep the slot forever:
  // drop it first if it has already exited, then let `adopt` decide atomically
  // whether the slot is really occupied.
  reap_exited(app);

  if listening() {
    adopt(app);
    return;
  }
  // A bundle (installed by scripts/install-local.sh) is enough on its own; the
  // repo is only the build-time fallback.
  let root = repo_root();
  if host_bundle().is_none() && root.is_none() {
    note("no host bundle and no repo root; run desktop/agent-desktop/scripts/install-local.sh (or set WAW_REPO_ROOT)");
    return;
  }

  let mut child = match spawn_host(root.as_deref()) {
    Ok(child) => child,
    Err(err) => {
      note(&format!("spawn failed: {err}"));
      return;
    }
  };
  note(&format!("spawned host pid {}", child.id()));

  let deadline = Instant::now() + START_TIMEOUT;
  while Instant::now() < deadline {
    if QUITTING.load(Ordering::SeqCst) {
      terminate_child(child);
      return;
    }
    if listening() {
      keep_or_terminate(app, HostHandle::Child(child));
      return;
    }
    // A missing tsx/Node exits immediately; don't make the caller wait the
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
    keep_or_terminate(app, HostHandle::Child(child));
  }
}

struct StartGuard<'a>(&'a TuiHostState);

impl Drop for StartGuard<'_> {
  fn drop(&mut self) {
    self.0.end_start();
  }
}

/**
 * Stop what we own, then start again — the frontend calls this when its health
 * probe keeps failing. Returns at once; the retry loop watches `/health`.
 */
pub fn restart(app: &AppHandle) {
  note("restart requested by the frontend");
  stop(app);
  if QUITTING.load(Ordering::SeqCst) {
    return;
  }
  let handle = app.clone();
  std::thread::spawn(move || {
    // A frontend retry or the single-instance callback may hold the start
    // token; a lost `begin_start` must not be the reason no host comes back.
    for _ in 0..3 {
      if QUITTING.load(Ordering::SeqCst) {
        return;
      }
      ensure_running(&handle);
      if listening() {
        note("host answers again after restart");
        return;
      }
      std::thread::sleep(Duration::from_millis(600));
    }
    note("restart did not bring the host up; the watchdog keeps trying");
  });
}

/** Whether the shell currently holds a handle for the host. */
fn owns_host(app: &AppHandle) -> bool {
  app.try_state::<TuiHostState>()
    .and_then(|state| state.handle.lock().ok().map(|slot| slot.is_some()))
    .unwrap_or(false)
}

/**
 * Drop a handle whose process already exited.
 *
 * `std::process::Child` is not reaped unless `try_wait`/`wait` is called, and a
 * host that exits on its own (`host::restart`, a crash) leaves a zombie for as
 * long as the app runs. Everything that asks "is that pid alive" — including
 * the host's own restart supervisor — then gets a yes.
 */
fn reap_exited(app: &AppHandle) {
  let Some(state) = app.try_state::<TuiHostState>() else {
    return;
  };
  let Ok(mut slot) = state.handle.lock() else {
    return;
  };
  let exited = match slot.as_mut() {
    Some(HostHandle::Child(child)) => matches!(child.try_wait(), Ok(Some(_))),
    Some(HostHandle::Pid(pid)) => !process_alive(*pid),
    None => false,
  };
  if exited {
    *slot = None;
  }
}

/**
 * The shell owns the host, so it also notices when the host is gone.
 *
 * Two exits are normal and must not be undone here: quitting the app (the
 * process is on its way out) and `host::restart` (its own supervisor brings a
 * replacement back within a second). Everything else — a crash, a supervisor
 * that could not spawn, a killing by the OS — used to leave the window with no
 * host and no way back until the app was relaunched. `ensure_running` adopts a
 * host that is already listening, so this never races a healthy process.
 */
pub fn watch_host(app: AppHandle) {
  std::thread::spawn(move || {
    let mut quiet = 0u32;
    let mut last_attempt: Option<Instant> = None;
    let mut last_adopt: Option<Instant> = None;
    loop {
      std::thread::sleep(WATCH_INTERVAL);
      if QUITTING.load(Ordering::SeqCst) {
        return;
      }
      reap_exited(&app);
      if listening() {
        quiet = 0;
        // `host::restart` brings its replacement back through a detached
        // supervisor, so the shell does not own the process that answers now.
        // Adopt it: quitting the app must still stop the host, and a second
        // restart must go through `stop` rather than race it.
        if QUITTING.load(Ordering::SeqCst) {
          return;
        }
        if !owns_host(&app)
          && last_adopt
            .map(|at: Instant| at.elapsed() >= WATCH_RETRY)
            .unwrap_or(true)
        {
          last_adopt = Some(Instant::now());
          adopt(&app);
        }
        continue;
      }
      quiet += 1;
      if quiet < WATCH_QUIET_CHECKS {
        continue;
      }
      if last_attempt
        .map(|at: Instant| at.elapsed() < WATCH_RETRY)
        .unwrap_or(false)
      {
        continue;
      }
      if QUITTING.load(Ordering::SeqCst) {
        return;
      }
      last_attempt = Some(Instant::now());
      note("host is not listening; starting it again");
      ensure_running(&app);
      quiet = 0;
    }
  });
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

/** Field 3 of `/proc/<pid>/stat`, after the parenthesised (possibly spaced) command. */
#[cfg(target_os = "linux")]
fn stat_state(stat: &str) -> Option<char> {
  let close = stat.rfind(')')?;
  stat.get(close + 2..)?.chars().next()
}

fn process_alive(pid: u32) -> bool {
  #[cfg(target_os = "linux")]
  {
    // A zombie still answers `kill(pid, 0)`. The desktop never reaps a host
    // that exited on its own until the app quits, so the state field is the
    // only honest answer here.
    if let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) {
      match stat_state(&stat) {
        Some('Z') | Some('X') => return false,
        Some(_) => return true,
        None => {}
      }
    }
  }
  #[cfg(unix)]
  unsafe {
    libc::kill(pid as i32, 0) == 0
  }
  #[cfg(not(unix))]
  {
    // CSV + an exact PID-field match: a plain substring test over the default
    // table matched pid 42 against 1242 (or a memory figure).
    let mut cmd = quiet(Command::new("tasklist"));
    cmd.args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]);
    let wanted = pid.to_string();
    cmd.output()
      .map(|out| {
        String::from_utf8_lossy(&out.stdout).lines().any(|line| {
          line.split(',')
            .nth(1)
            .map(|field| field.trim().trim_matches('"') == wanted)
            .unwrap_or(false)
        })
      })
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

/**
 * Ask the host to stop itself (and dispose its children in process order).
 *
 * An adopted host may not lead its own process group (started by hand with
 * `pnpm --filter @waw/tui host`), so a group signal cannot reach bdy-core, MCP
 * servers or detached jobs. Only the host can reap them. A host that predates
 * this route answers 404; the caller then falls back to signals.
 */
fn request_shutdown(pid: u32) {
  if health().map(|h| h.pid) != Some(pid) {
    return;
  }
  let Ok(mut stream) =
    TcpStream::connect_timeout(&addr(), Duration::from_millis(400))
  else {
    return;
  };
  let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
  let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
  let request = "POST /shutdown HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
  if stream.write_all(request.as_bytes()).is_err() {
    return;
  }
  let mut buf = [0u8; 64];
  let _ = stream.read(&mut buf);
}

fn terminate_pid(pid: u32) {
  request_shutdown(pid);
  if wait_dead(pid, TERM_GRACE) {
    return;
  }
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
    let mut cmd = quiet(Command::new("taskkill"));
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    let _ = cmd.status();
  }
}

fn terminate_child(mut child: Child) {
  let pid = child.id();
  request_shutdown(pid);
  // Give the graceful path the same budget the signal path gets. `Child` must
  // reap (a zombie still answers kill(pid, 0), so `wait_dead` cannot be used).
  let graceful = Instant::now() + TERM_GRACE;
  while Instant::now() < graceful {
    if let Ok(Some(_)) = child.try_wait() {
      return;
    }
    std::thread::sleep(Duration::from_millis(40));
  }
  #[cfg(unix)]
  {
    signal(pid as i32, libc::SIGTERM);
  }
  // `Child::kill` only signals the process it spawned. On Windows the host can
  // be a pnpm/node wrapper whose own children (bdy-core, remote workers) would
  // survive it, so ask taskkill for the whole tree first.
  #[cfg(not(unix))]
  {
    let mut cmd = quiet(Command::new("taskkill"));
    cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
    let _ = cmd.status();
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
  let Ok(mut slot) = state.handle.lock() else {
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
  fn health_reads_identity_and_pid() {
    let port = serve_once(
      "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n\
       {\"ok\":true,\"ready\":true,\"instance\":\"4242-1793794344315\",\
       \"service\":\"tui-host\",\"protocol\":1,\"pid\":4242}",
    );
    let health = health_at(port).expect("health");
    assert_eq!(health.pid, 4242);
    assert_eq!(health.service.as_deref(), Some("tui-host"));
    assert_eq!(health.protocol, Some(1));
  }

  #[test]
  fn health_falls_back_to_the_instance_pid() {
    let port = serve_once(
      "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n\
       {\"ok\":true,\"ready\":true,\"instance\":\"4243-1793794344315\"}",
    );
    let health = health_at(port).expect("health");
    assert_eq!(health.pid, 4243);
    assert_eq!(health.service, None);
  }

  #[test]
  fn health_ignores_a_foreign_service() {
    let port = serve_once("HTTP/1.1 200 OK\r\n\r\n{\"ok\":false}");
    assert!(health_at(port).is_none());
  }

  /**
   * The host usually IS a zombie when anything asks: it exited on its own and
   * the shell reaps only when the app quits. Reading the state field is what
   * keeps `wait_dead` and the restart supervisor from waiting on a corpse.
   */
  #[cfg(target_os = "linux")]
  #[test]
  fn stat_state_reads_field_three() {
    assert_eq!(stat_state("1234 (node) S 1 1234 1234 0 -1"), Some('S'));
    assert_eq!(stat_state("1234 (node) Z 1 1234 1234 0 -1"), Some('Z'));
    // A command name may contain spaces and parentheses.
    assert_eq!(stat_state("77 (my host (tui)) R 1"), Some('R'));
    assert_eq!(stat_state("garbage"), None);
  }

  #[cfg(target_os = "linux")]
  #[test]
  fn process_alive_is_false_for_a_zombie() {
    // A child that exited is a zombie until this process reaps it.
    let mut child = Command::new("true").spawn().unwrap();
    let pid = child.id();
    std::thread::sleep(Duration::from_millis(150));
    assert!(!process_alive(pid), "an exited child must not read as alive");
    let _ = child.wait();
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

  #[test]
  fn store_locked_refuses_a_handle_after_quit() {
    let mut slot = None;
    let outcome = store_locked(&mut slot, HostHandle::Pid(7), true, false);
    assert!(matches!(outcome, StoreOutcome::Quit(HostHandle::Pid(7))));
    assert!(slot.is_none(), "a store after stop must not repopulate the slot");
  }

  #[test]
  fn store_locked_keeps_an_owned_handle_when_asked() {
    let mut slot = Some(HostHandle::Pid(1));
    let outcome = store_locked(&mut slot, HostHandle::Pid(2), false, true);
    assert!(matches!(outcome, StoreOutcome::Occupied(HostHandle::Pid(2))));
    assert!(matches!(slot, Some(HostHandle::Pid(1))));
  }

  #[test]
  fn store_locked_replaces_and_returns_the_previous_handle() {
    let mut slot = Some(HostHandle::Pid(1));
    let outcome = store_locked(&mut slot, HostHandle::Pid(2), false, false);
    assert!(matches!(outcome, StoreOutcome::Replaced(HostHandle::Pid(1))));
    assert!(matches!(slot, Some(HostHandle::Pid(2))));
  }

  #[test]
  fn store_locked_fills_an_empty_slot() {
    let mut slot = None;
    let outcome = store_locked(&mut slot, HostHandle::Pid(3), false, true);
    assert!(matches!(outcome, StoreOutcome::Stored));
    assert!(matches!(slot, Some(HostHandle::Pid(3))));
  }
}
