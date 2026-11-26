/**
 * The OS seam for the shell, in the shape `native/waw-remote-agent` uses: one
 * module per platform exposing the same functions, and no `#[cfg]` left in the
 * supervisor's logic.
 *
 * The split is by compilation target, not by a runtime check: a Linux build
 * compiles `proc_unix.rs` and nothing of the Windows side, and the reverse. That
 * is what keeps a Windows change from being able to alter Linux behaviour.
 *
 * | function                    | POSIX                                   | Windows                              |
 * | --------------------------- | --------------------------------------- | ------------------------------------ |
 * | `quiet`                     | nothing                                 | `CREATE_NO_WINDOW`                   |
 * | `isolate`                   | own process group                       | nothing (the job is the unit)        |
 * | `after_spawn`               | nothing                                 | assign to the app's `KILL_ON_JOB_CLOSE` job |
 * | `attach`                    | nothing (an adopted host keeps its group) | join an adopted host to that job   |
 * | `is_host_process`           | `/proc/<pid>/cmdline`                   | image name `node.exe`                |
 * | `process_alive`             | `/proc/<pid>/stat`, then `kill(pid, 0)` | `OpenProcess` + `GetExitCodeProcess` |
 * | `kill_soft`                 | `SIGTERM` (group first)                 | `taskkill /T`                        |
 * | `kill_hard`                 | `SIGKILL` (group first)                 | `taskkill /T /F`                     |
 */
#[cfg(unix)]
mod proc_unix;
#[cfg(unix)]
pub use proc_unix::{
  after_spawn, attach, is_host_process, isolate, kill_hard, kill_soft, process_alive, quiet,
};

#[cfg(windows)]
mod proc_windows;
#[cfg(windows)]
pub use proc_windows::{
  after_spawn, attach, is_host_process, isolate, kill_hard, kill_soft, process_alive, quiet,
};
