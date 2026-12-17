/**
 * POSIX half of the OS seam.
 *
 * Every body here is the code the supervisor already ran, moved unchanged from
 * `tui_host.rs` — that is what makes the Linux build provably the same after
 * the split. `native/waw-remote-agent/proc_unix.go` is the same arrangement in
 * Go: process groups and signals on this side, `proc_windows.rs` on the other.
 */
use std::fs;
use std::process::{Child, Command};

/** Nothing to hide: a POSIX child inherits the terminal it already has. */
pub fn quiet(command: Command) -> Command {
    command
}

/**
 * Its own process group: killing -pid also reaches anything Node spawns, and a
 * wrapper can no longer survive the app.
 */
pub fn isolate(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

/** The group made by `isolate` is the unit of teardown; there is nothing to add. */
pub fn after_spawn(_child: &Child) {}

/**
 * Nothing to do on POSIX: an adopted host keeps whatever group it was started
 * in, and there is no way to make an unrelated process die with this one. Quit
 * still stops it by pid.
 */
pub fn attach(_pid: u32) {}

/**
 * SEC-181: a `u32` outside `2..=i32::MAX` cannot be cast to `pid_t` safely
 * (`u32::MAX as i32 == -1`, and `kill(-1, sig)` signals every process the user
 * can reach). Callers must reject invalid pids before the cast.
 */
fn valid_pid(pid: u32) -> Option<i32> {
    if pid < 2 || pid > i32::MAX as u32 {
        None
    } else {
        Some(pid as i32)
    }
}

fn signal(pid: i32, sig: i32) {
    if pid < 2 {
        return;
    }
    // Negative pid targets the whole process group led by `pid`. A host adopted
    // from an older instance may not lead its own group; fall back to the pid so
    // adoption still stops it.
    unsafe {
        if libc::kill(-pid, sig) != 0 {
            libc::kill(pid, sig);
        }
    }
}

pub fn kill_soft(pid: u32) {
    if let Some(valid) = valid_pid(pid) {
        signal(valid, libc::SIGTERM);
    }
}

pub fn kill_hard(pid: u32) {
    if let Some(valid) = valid_pid(pid) {
        signal(valid, libc::SIGKILL);
    }
}

/** Only a process running the TUI host is ours to kill (extra gate on Linux). */
#[cfg(target_os = "linux")]
pub fn is_host_process(pid: u32) -> bool {
    fs::read(format!("/proc/{pid}/cmdline"))
        .map(|raw| String::from_utf8_lossy(&raw).contains("http-host"))
        .unwrap_or(false)
}

#[cfg(not(target_os = "linux"))]
pub fn is_host_process(_pid: u32) -> bool {
    // Without /proc the service name in /health is the identity check; an older
    // host that predates it is adopted only on Linux (cmdline gate above).
    true
}

/** Field 3 of `/proc/<pid>/stat`, after the parenthesised (possibly spaced) command. */
#[cfg(target_os = "linux")]
fn stat_state(stat: &str) -> Option<char> {
    let close = stat.rfind(')')?;
    stat.get(close + 2..)?.chars().next()
}

pub fn process_alive(pid: u32) -> bool {
    let Some(valid) = valid_pid(pid) else {
        return false;
    };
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
    unsafe { libc::kill(valid, 0) == 0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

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
        assert!(
            !process_alive(pid),
            "an exited child must not read as alive"
        );
        let _ = child.wait();
    }

    #[test]
    fn process_alive_sees_this_process() {
        assert!(process_alive(std::process::id()));
    }

    #[test]
    fn invalid_pids_are_rejected_before_the_i32_cast() {
        assert_eq!(valid_pid(0), None);
        assert_eq!(valid_pid(1), None);
        assert_eq!(valid_pid(u32::MAX), None);
        assert_eq!(valid_pid(i32::MAX as u32 + 1), None);
        assert_eq!(valid_pid(2), Some(2));
        assert_eq!(valid_pid(i32::MAX as u32), Some(i32::MAX));
        // Must not reach kill(-1) / kill(0): both would return false here.
        assert!(!process_alive(0));
        assert!(!process_alive(1));
        assert!(!process_alive(u32::MAX));
        kill_soft(0);
        kill_soft(u32::MAX);
        kill_hard(0);
        kill_hard(u32::MAX);
    }
}
