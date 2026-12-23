//! Long-lived shell jobs for the desktop `shell::exec` budget.
//!
//! The sidecar owns the process, its pipes and its process group; TS owns the
//! foreground budget, approval and task adoption. A job starts here, is polled
//! by the host, and is killed explicitly. It never gets a deadline of its own:
//! the budget is "how long the conversation waits", not "how long the command
//! may live".

use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;

use crate::shell;

const PIPE_DRAIN_GRACE_MS: u64 = 500;
const CHUNK_KEEP_BYTES: usize = 1 << 20;
const TAIL_KEEP_CHARS: usize = 131_072;
const MAX_SETTLED_JOBS: usize = 16;
const SETTLED_TTL: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
enum StreamKind {
    Out,
    Err,
}

struct Chunk {
    offset: u64,
    data: Vec<u8>,
}

struct JobState {
    stdout: String,
    stderr: String,
    out_dropped: usize,
    err_dropped: usize,
    tail_out: String,
    tail_err: String,
    tail_out_chars: usize,
    tail_err_chars: usize,
    out_total: u64,
    err_total: u64,
    out_chunks: VecDeque<Chunk>,
    err_chunks: VecDeque<Chunk>,
    out_chunk_bytes: usize,
    err_chunk_bytes: usize,
    readers: usize,
    raw_keep: usize,
    exit_code: Option<i32>,
    settled: bool,
    settled_at: Option<Instant>,
    timed_out: bool,
}

pub struct Job {
    pub pid: u32,
    state: Arc<Mutex<JobState>>,
}

pub struct JobRegistry {
    jobs: Mutex<HashMap<String, Arc<Job>>>,
    next: AtomicU64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOutcome {
    pub id: String,
    pub pid: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkOut {
    pub o: u64,
    pub d: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailOut {
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollOutcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub truncated: bool,
    pub settled: bool,
    pub tail: TailOut,
    pub out: Vec<ChunkOut>,
    pub err: Vec<ChunkOut>,
    pub out_reset: bool,
    pub err_reset: bool,
    pub total_out: u64,
    pub total_err: u64,
}

impl JobRegistry {
    pub fn new() -> Self {
        Self {
            jobs: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
        }
    }

    pub fn start(
        &self,
        command: &str,
        cwd: &str,
        env: &[(String, String)],
        shell_name: Option<&str>,
        max_output: usize,
    ) -> Result<StartOutcome, String> {
        let target = shell_name
            .map(shell::target_for)
            .unwrap_or_else(shell::resolve_target);
        let raw_keep = std::cmp::max(4096, max_output.saturating_mul(4));
        let mut process = shell::build_command(command, &target, cwd, None, Some(env));
        process
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = process.spawn().map_err(|err| err.to_string())?;
        let pid = child.id();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let state = Arc::new(Mutex::new(JobState {
            stdout: String::new(),
            stderr: String::new(),
            out_dropped: 0,
            err_dropped: 0,
            tail_out: String::new(),
            tail_err: String::new(),
            tail_out_chars: 0,
            tail_err_chars: 0,
            out_total: 0,
            err_total: 0,
            out_chunks: VecDeque::new(),
            err_chunks: VecDeque::new(),
            out_chunk_bytes: 0,
            err_chunk_bytes: 0,
            readers: usize::from(stdout.is_some()) + usize::from(stderr.is_some()),
            raw_keep,
            exit_code: None,
            settled: false,
            settled_at: None,
            timed_out: false,
        }));
        if let Some(pipe) = stdout {
            let state = state.clone();
            thread::spawn(move || read_stream(pipe, state, StreamKind::Out));
        }
        if let Some(pipe) = stderr {
            let state = state.clone();
            thread::spawn(move || read_stream(pipe, state, StreamKind::Err));
        }
        let state_for_wait = state.clone();
        thread::spawn(move || wait_for_child(child, state_for_wait));

        self.prune_settled(None);
        let id = format!("job-{}", self.next.fetch_add(1, Ordering::SeqCst));
        let job = Arc::new(Job { pid, state });
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.insert(id.clone(), job);
        }
        Ok(StartOutcome { id, pid })
    }

    pub fn poll(
        &self,
        id: &str,
        out_since: u64,
        err_since: u64,
        max_output: usize,
        tail_bytes: usize,
    ) -> Result<PollOutcome, String> {
        let job = self.job(id)?;
        let outcome = {
            let state = job.state.lock().map_err(|_| "job state poisoned")?;
            let out = shell::cap_head_tail(&shell::decode_shell_output(&state.stdout), max_output);
            let err = shell::cap_head_tail(&shell::decode_shell_output(&state.stderr), max_output);
            let note = |dropped: usize| {
                if dropped > 0 {
                    format!("… [{dropped} chars dropped] …\n")
                } else {
                    String::new()
                }
            };
            let (tail_out, out_cut) =
                shell::tail_cap(&shell::decode_shell_output(&state.tail_out), tail_bytes);
            let (tail_err, err_cut) =
                shell::tail_cap(&shell::decode_shell_output(&state.tail_err), tail_bytes);
            PollOutcome {
                stdout: format!("{}{}", note(state.out_dropped), out.0),
                stderr: format!("{}{}", note(state.err_dropped), err.0),
                exit_code: state.exit_code,
                timed_out: state.timed_out,
                truncated: state.out_dropped > 0 || state.err_dropped > 0 || out.1 || err.1,
                settled: state.settled,
                tail: TailOut {
                    stdout: tail_out,
                    stderr: tail_err,
                    truncated: out_cut || err_cut,
                },
                out: chunks_since(&state.out_chunks, out_since),
                err: chunks_since(&state.err_chunks, err_since),
                out_reset: reset_needed(&state.out_chunks, out_since),
                err_reset: reset_needed(&state.err_chunks, err_since),
                total_out: state.out_total,
                total_err: state.err_total,
            }
        };
        if outcome.settled {
            self.prune_settled(Some(id));
        }
        Ok(outcome)
    }

    pub fn kill(&self, id: &str, reason: &str) -> Result<(), String> {
        let job = self.job(id)?;
        let pid = job.pid;
        let settled = job.state.lock().map(|state| state.settled).unwrap_or(false);
        if settled {
            return Ok(());
        }
        if reason == "abort" {
            kill_abort(pid, job.state.clone());
        } else {
            shell::kill_tree(Some(pid));
        }
        Ok(())
    }

    pub fn shutdown_all(&self) {
        let active: Vec<Arc<Job>> = self
            .jobs
            .lock()
            .map(|jobs| {
                jobs.values()
                    .filter(|job| {
                        job.state
                            .lock()
                            .map(|state| !state.settled)
                            .unwrap_or(false)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        if active.is_empty() {
            return;
        }
        #[cfg(unix)]
        {
            for job in &active {
                unsafe {
                    libc::kill(-(job.pid as i32), libc::SIGTERM);
                }
            }
            let deadline = Instant::now() + Duration::from_millis(100);
            while Instant::now() < deadline {
                let any_running = active.iter().any(|job| {
                    job.state
                        .lock()
                        .map(|state| !state.settled)
                        .unwrap_or(false)
                });
                if !any_running {
                    return;
                }
                thread::sleep(Duration::from_millis(10));
            }
            for job in &active {
                let still_running = job
                    .state
                    .lock()
                    .map(|state| !state.settled)
                    .unwrap_or(false);
                if still_running {
                    unsafe {
                        libc::kill(-(job.pid as i32), libc::SIGKILL);
                    }
                }
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            for job in &active {
                let _ = std::process::Command::new("taskkill.exe")
                    .args(["/PID", &job.pid.to_string(), "/T", "/F"])
                    .creation_flags(0x0800_0000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
    }

    fn prune_settled(&self, keep_id: Option<&str>) {
        let now = Instant::now();
        let Ok(mut jobs) = self.jobs.lock() else {
            return;
        };
        let mut settled: Vec<(String, Instant)> = Vec::new();
        for (id, job) in jobs.iter() {
            if let Ok(state) = job.state.lock() {
                if state.settled {
                    let at = state.settled_at.unwrap_or(now);
                    settled.push((id.clone(), at));
                }
            }
        }
        let mut remaining: Vec<(String, Instant)> = Vec::with_capacity(settled.len());
        for (id, at) in settled {
            if keep_id != Some(id.as_str()) && now.saturating_duration_since(at) > SETTLED_TTL {
                jobs.remove(&id);
            } else {
                remaining.push((id, at));
            }
        }
        if remaining.len() > MAX_SETTLED_JOBS {
            remaining.sort_by_key(|(id, at)| (keep_id == Some(id.as_str()), *at));
            let to_remove = remaining.len() - MAX_SETTLED_JOBS;
            for (id, _) in remaining.into_iter().take(to_remove) {
                if keep_id != Some(id.as_str()) {
                    jobs.remove(&id);
                }
            }
        }
    }

    fn job(&self, id: &str) -> Result<Arc<Job>, String> {
        self.jobs
            .lock()
            .map_err(|_| "job registry poisoned".to_string())?
            .get(id)
            .cloned()
            .ok_or_else(|| format!("unknown shell job: {id}"))
    }
}

fn chunks_since(chunks: &VecDeque<Chunk>, since: u64) -> Vec<ChunkOut> {
    chunks
        .iter()
        .filter(|chunk| chunk.offset >= since)
        .map(|chunk| ChunkOut {
            o: chunk.offset,
            d: base64::engine::general_purpose::STANDARD.encode(&chunk.data),
        })
        .collect()
}

fn reset_needed(chunks: &VecDeque<Chunk>, since: u64) -> bool {
    chunks
        .front()
        .map(|chunk| since < chunk.offset)
        .unwrap_or(false)
}

fn read_stream<R: Read>(mut pipe: R, state: Arc<Mutex<JobState>>, kind: StreamKind) {
    let mut buffer = [0u8; 16 * 1024];
    loop {
        match pipe.read(&mut buffer) {
            Ok(0) => break,
            Ok(size) => {
                let bytes = &buffer[..size];
                let text = String::from_utf8_lossy(bytes);
                if let Ok(mut state) = state.lock() {
                    append_text(&mut state, kind, &text, bytes);
                }
            }
            Err(_) => break,
        }
    }
    if let Ok(mut state) = state.lock() {
        state.readers = state.readers.saturating_sub(1);
    }
}

fn append_text(state: &mut JobState, kind: StreamKind, text: &str, bytes: &[u8]) {
    match kind {
        StreamKind::Out => {
            shell::fold_append(
                &mut state.stdout,
                &mut state.out_dropped,
                text,
                state.raw_keep,
            );
            append_tail(&mut state.tail_out, &mut state.tail_out_chars, text);
            let offset = state.out_total;
            state.out_total += bytes.len() as u64;
            push_chunk(
                &mut state.out_chunks,
                &mut state.out_chunk_bytes,
                offset,
                bytes,
            );
        }
        StreamKind::Err => {
            shell::fold_append(
                &mut state.stderr,
                &mut state.err_dropped,
                text,
                state.raw_keep,
            );
            append_tail(&mut state.tail_err, &mut state.tail_err_chars, text);
            let offset = state.err_total;
            state.err_total += bytes.len() as u64;
            push_chunk(
                &mut state.err_chunks,
                &mut state.err_chunk_bytes,
                offset,
                bytes,
            );
        }
    }
}

fn append_tail(tail: &mut String, char_count: &mut usize, text: &str) {
    tail.push_str(text);
    *char_count += text.chars().count();
    if *char_count > TAIL_KEEP_CHARS {
        let drop = *char_count - TAIL_KEEP_CHARS;
        if let Some((byte_idx, _)) = tail.char_indices().nth(drop) {
            tail.drain(..byte_idx);
            *char_count = TAIL_KEEP_CHARS;
        }
    }
}

fn push_chunk(chunks: &mut VecDeque<Chunk>, bytes_total: &mut usize, offset: u64, data: &[u8]) {
    *bytes_total += data.len();
    chunks.push_back(Chunk {
        offset,
        data: data.to_vec(),
    });
    while *bytes_total > CHUNK_KEEP_BYTES && chunks.len() > 1 {
        if let Some(front) = chunks.pop_front() {
            *bytes_total = bytes_total.saturating_sub(front.data.len());
        }
    }
}

fn wait_for_child(mut child: Child, state: Arc<Mutex<JobState>>) {
    let code = child.wait().ok().and_then(|status| status.code());
    let until = Instant::now() + Duration::from_millis(PIPE_DRAIN_GRACE_MS);
    loop {
        let done = state.lock().map(|state| state.readers == 0).unwrap_or(true);
        if done || Instant::now() >= until {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    if let Ok(mut state) = state.lock() {
        state.exit_code = code;
        state.settled = true;
        state.settled_at = Some(Instant::now());
    }
}

#[cfg(unix)]
fn kill_abort(pid: u32, state: Arc<Mutex<JobState>>) {
    unsafe {
        libc::kill(pid as i32, libc::SIGTERM);
    }
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(500));
        let settled = state.lock().map(|s| s.settled).unwrap_or(true);
        if settled {
            return;
        }
        unsafe {
            libc::kill(pid as i32, libc::SIGKILL);
        }
    });
}

#[cfg(windows)]
fn kill_abort(pid: u32, _state: Arc<Mutex<JobState>>) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill.exe")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wait_settled(registry: &JobRegistry, id: &str) -> PollOutcome {
        let started = Instant::now();
        loop {
            let poll = registry.poll(id, 0, 0, 1024, 1024).unwrap();
            if poll.settled {
                return poll;
            }
            if started.elapsed() > Duration::from_secs(5) {
                panic!("job did not settle");
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn runs_and_polls_a_job() {
        let registry = JobRegistry::new();
        let (cmd, sh) = if cfg!(windows) {
            ("Write-Output 'one'; [Console]::Error.WriteLine('two')", None)
        } else {
            ("printf 'one\\n'; printf 'two\\n' >&2", Some("sh"))
        };
        let started = registry.start(cmd, ".", &[], sh, 1024).unwrap();
        let poll = wait_settled(&registry, &started.id);
        assert_eq!(poll.stdout, "one");
        assert_eq!(poll.stderr, "two");
        assert_eq!(poll.exit_code, Some(0));
        assert!(!poll.timed_out);
    }

    #[test]
    fn shutdown_kills_a_running_job() {
        let registry = JobRegistry::new();
        let (cmd, sh) = if cfg!(windows) {
            ("Start-Sleep -Seconds 5", None)
        } else {
            ("sleep 5", Some("sh"))
        };
        let started = registry.start(cmd, ".", &[], sh, 1024).unwrap();
        registry.shutdown_all();
        let poll = wait_settled(&registry, &started.id);
        // Unix reports a signal death as `None`; Windows TerminateProcess (via
        // taskkill) surfaces a non-zero code instead of null.
        #[cfg(unix)]
        assert_eq!(poll.exit_code, None);
        #[cfg(windows)]
        assert_ne!(poll.exit_code, Some(0));
    }

    #[test]
    fn shutdown_all_skips_settled_jobs_and_completes_quickly() {
        let registry = JobRegistry::new();
        let (cmd, sh) = if cfg!(windows) {
            ("Write-Output 'ok'", None)
        } else {
            ("true", Some("sh"))
        };
        for _ in 0..25 {
            let started = registry.start(cmd, ".", &[], sh, 1024).unwrap();
            let poll = wait_settled(&registry, &started.id);
            assert_eq!(poll.exit_code, Some(0));
        }
        let len = registry.jobs.lock().unwrap().len();
        assert!(
            len <= MAX_SETTLED_JOBS,
            "expected <= {MAX_SETTLED_JOBS} settled jobs, got {len}"
        );
        let started = Instant::now();
        registry.shutdown_all();
        assert!(
            started.elapsed() < Duration::from_millis(300),
            "shutdown_all took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn append_tail_trims_multibyte_utf8_without_splitting() {
        let mut tail = String::new();
        let mut char_count = 0usize;
        let prefix = "a".repeat(TAIL_KEEP_CHARS - 2);
        let mid = "😀中";
        let suffix = "🚀界z";
        append_tail(&mut tail, &mut char_count, &prefix);
        append_tail(&mut tail, &mut char_count, mid);
        append_tail(&mut tail, &mut char_count, suffix);

        let full = format!("{prefix}{mid}{suffix}");
        let expected: String = full
            .chars()
            .skip(full.chars().count() - TAIL_KEEP_CHARS)
            .collect();
        assert_eq!(char_count, TAIL_KEEP_CHARS);
        assert_eq!(tail.chars().count(), TAIL_KEEP_CHARS);
        assert_eq!(tail, expected);
        assert!(tail.ends_with(suffix));
    }

    #[test]
    fn kill_abort_does_not_panic_and_respects_settled_state() {
        let registry = JobRegistry::new();
        let (fast_cmd, sleep_cmd, sh) = if cfg!(windows) {
            ("Write-Output 'done'", "Start-Sleep -Seconds 5", None)
        } else {
            ("true", "sleep 5", Some("sh"))
        };
        let fast = registry.start(fast_cmd, ".", &[], sh, 1024).unwrap();
        let fast_poll = wait_settled(&registry, &fast.id);
        assert_eq!(fast_poll.exit_code, Some(0));
        assert!(registry.kill(&fast.id, "abort").is_ok());

        let running = registry.start(sleep_cmd, ".", &[], sh, 1024).unwrap();
        assert!(registry.kill(&running.id, "abort").is_ok());
        let poll = wait_settled(&registry, &running.id);
        #[cfg(unix)]
        assert_eq!(poll.exit_code, None);
        #[cfg(windows)]
        assert_ne!(poll.exit_code, Some(0));
    }
}
