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
        Ok(PollOutcome {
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
        })
    }

    pub fn kill(&self, id: &str, reason: &str) -> Result<(), String> {
        let job = self.job(id)?;
        let pid = job.pid;
        let settled = job.state.lock().map(|state| state.settled).unwrap_or(false);
        if settled {
            return Ok(());
        }
        if reason == "abort" {
            kill_abort(pid);
        } else {
            shell::kill_tree(Some(pid));
        }
        Ok(())
    }

    pub fn shutdown_all(&self) {
        let pids: Vec<u32> = self
            .jobs
            .lock()
            .map(|jobs| jobs.values().map(|job| job.pid).collect())
            .unwrap_or_default();
        for pid in pids {
            shell::kill_tree(Some(pid));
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
            append_tail(&mut state.tail_out, text);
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
            append_tail(&mut state.tail_err, text);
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

fn append_tail(tail: &mut String, text: &str) {
    tail.push_str(text);
    let chars: Vec<char> = tail.chars().collect();
    if chars.len() > TAIL_KEEP_CHARS {
        *tail = chars[chars.len() - TAIL_KEEP_CHARS..].iter().collect();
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
    }
}

#[cfg(unix)]
fn kill_abort(pid: u32) {
    unsafe {
        libc::kill(pid as i32, libc::SIGTERM);
    }
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(500));
        unsafe {
            libc::kill(pid as i32, libc::SIGKILL);
        }
    });
}

#[cfg(windows)]
fn kill_abort(pid: u32) {
    let _ = std::process::Command::new("taskkill.exe")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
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
}
