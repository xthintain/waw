/**
 * Windows half of the OS seam.
 *
 * Mirrors `native/waw-remote-agent/proc_windows.go`, which is the side of that
 * pair the repo already trusts: no console for the children, `taskkill /T /F`
 * for the tree, and a Job Object with `KILL_ON_JOB_CLOSE` so a forcibly killed
 * app cannot leave the host (or anything it spawned) behind. The identity check
 * replaces the `/proc/<pid>/cmdline` read with the process image name.
 */
use std::process::{Child, Command};
use std::sync::OnceLock;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, STILL_ACTIVE};
use windows_sys::Win32::System::JobObjects::{
  AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
  SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
  JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
  GetExitCodeProcess, OpenProcess, QueryFullProcessImageNameW,
  PROCESS_QUERY_LIMITED_INFORMATION,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/**
 * Spawn without a console window.
 *
 * The app is a GUI-subsystem process, so CreateProcess hands every console
 * child (node, tasklist, taskkill) a console of its own — that is the black
 * window that popped up on every launch, and the watchdog's `tasklist` poll
 * would flash one every few seconds. CREATE_NO_WINDOW hides the console
 * without touching stdio (the host's output still goes to the log file).
 */
pub fn quiet(mut command: Command) -> Command {
  use std::os::windows::process::CommandExt;
  command.creation_flags(CREATE_NO_WINDOW);
  command
}

/**
 * There is no process group to join here: the Job Object assigned in
 * `after_spawn` is the unit of teardown, and it covers grandchildren the same
 * way a POSIX group does.
 */
pub fn isolate(_command: &mut Command) {}

/**
 * Put the child in the app's job so it dies with the app even when the app is
 * killed rather than closed.
 *
 * `taskkill /T /F` in `stop()` handles the normal quit; this covers the paths
 * that never reach it (Task Manager, a crash, logging off). A failure here is
 * not fatal: the process simply keeps the pre-split behaviour, where only an
 * explicit `taskkill` reaches it.
 */
pub fn after_spawn(child: &Child) {
  use std::os::windows::io::AsRawHandle;
  let Some(job) = app_job() else {
    return;
  };
  unsafe {
    AssignProcessToJobObject(job.0, child.as_raw_handle() as HANDLE);
  }
}

/**
 * Put a host this app did NOT spawn into the same job.
 *
 * Adoption is the common path when the port is already served — a host started
 * by hand (`pnpm --filter @waw/tui host`) or left by a previous instance. The
 * pid teardown on quit reaches it, but a force-killed shell has no chance to
 * run that, so without this the adopted host (and its children) outlives the
 * app exactly as a spawned one used to.
 *
 * Best effort: a host already inside another job cannot join a second one, and
 * the caller keeps the pid as its fallback.
 */
pub fn attach(pid: u32) {
  use windows_sys::Win32::System::Threading::{PROCESS_SET_QUOTA, PROCESS_TERMINATE, OpenProcess};
  let Some(job) = app_job() else {
    return;
  };
  unsafe {
    let handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
    if handle.is_null() {
      return;
    }
    AssignProcessToJobObject(job.0, handle);
    CloseHandle(handle);
  }
}

struct Job(HANDLE);

// A HANDLE is a process-wide handle value, not a pointer into this thread's
// state; the job is created once and only ever passed back to the kernel.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Drop for Job {
  fn drop(&mut self) {
    unsafe {
      CloseHandle(self.0);
    }
  }
}

/**
 * One job for the whole app, created on first use. Processes assigned to it are
 * killed by the OS when this handle closes — including when the app is
 * terminated without running its exit handler.
 */
static JOB: OnceLock<Option<Job>> = OnceLock::new();

fn app_job() -> Option<&'static Job> {
  JOB
    .get_or_init(|| unsafe {
      let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
      if job.is_null() {
        return None;
      }
      let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
      limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
      let applied = SetInformationJobObject(
        job,
        JobObjectExtendedLimitInformation,
        &limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const core::ffi::c_void,
        std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
      );
      if applied == 0 {
        CloseHandle(job);
        return None;
      }
      Some(Job(job))
    })
    .as_ref()
}

fn image_name(pid: u32) -> Option<String> {
  unsafe {
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if handle.is_null() {
      return None;
    }
    let mut buffer = [0u16; 260];
    let mut size = buffer.len() as u32;
    let read = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size);
    CloseHandle(handle);
    if read == 0 {
      return None;
    }
    let path = String::from_utf16_lossy(&buffer[..size as usize]);
    path.rsplit(['\\', '/']).next().map(str::to_owned)
  }
}

/**
 * A pid is ours only when it runs the Node host.
 *
 * Linux reads the command line from `/proc`; Windows has no cheap equivalent,
 * so the gate is the image name (`node.exe`) — together with the `/health`
 * `service`/`protocol` fields that is enough to reject a recycled pid that now
 * belongs to something else. When the image cannot be read at all (access
 * denied) the answer is "not ours": this app could not stop that process
 * either, and adopting it would only kill the wrong thing later.
 */
pub fn is_host_process(pid: u32) -> bool {
  image_name(pid).is_some_and(|name| name.eq_ignore_ascii_case("node.exe"))
}

pub fn process_alive(pid: u32) -> bool {
  // No zombies on Windows: a dead pid either refuses to open or opens with an
  // exit code other than STILL_ACTIVE.
  unsafe {
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if !handle.is_null() {
      let mut code: u32 = 0;
      let read = GetExitCodeProcess(handle, &mut code);
      CloseHandle(handle);
      if read != 0 {
        return code == STILL_ACTIVE as u32;
      }
    }
  }
  // Access denied (another user's process) or the API refused. The watch loop
  // must not mistake "cannot ask" for "gone", so fall back to tasklist: CSV +
  // an exact PID-field match, because a plain substring test over the default
  // table matched pid 42 against 1242 (or a memory figure).
  let mut cmd = quiet(Command::new("tasklist"));
  cmd.args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]);
  let wanted = pid.to_string();
  cmd
    .output()
    .map(|out| {
      String::from_utf8_lossy(&out.stdout).lines().any(|line| {
        line
          .split(',')
          .nth(1)
          .map(|field| field.trim().trim_matches('"') == wanted)
          .unwrap_or(false)
      })
    })
    .unwrap_or(true)
}

fn taskkill(pid: u32, force: bool) {
  let pid = pid.to_string();
  let mut args = vec!["/PID", pid.as_str(), "/T"];
  if force {
    args.push("/F");
  }
  let mut cmd = quiet(Command::new("taskkill"));
  cmd.args(args);
  let _ = cmd.status();
}

/**
 * The closest thing to SIGTERM: a `WM_CLOSE` walk of the tree. Console
 * processes usually ignore it, which is why `kill_hard` follows.
 */
pub fn kill_soft(pid: u32) {
  taskkill(pid, false);
}

pub fn kill_hard(pid: u32) {
  taskkill(pid, true);
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn process_alive_sees_this_process() {
    assert!(process_alive(std::process::id()));
  }

  #[test]
  fn process_alive_is_false_for_an_impossible_pid() {
    // Not 0: that is the idle process, which `tasklist` lists like any other.
    assert!(!process_alive(4_000_000));
    assert!(!process_alive(u32::MAX - 1));
  }

  #[test]
  fn this_app_is_not_the_node_host() {
    // The shell is WAW.exe; the identity gate must not adopt a copy of itself.
    assert!(!is_host_process(std::process::id()));
  }
}
