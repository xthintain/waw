//! The process half of `runShell`, shared by tools that shell out.
//!
//! `code::map` is the first user: it needs the exact shell target selection,
//! quoting, process-group kill, 60s deadline and output decoding that the TS
//! runner provides. This module deliberately stops at one foreground command;
//! background jobs, detach and task adoption remain TS concerns (`shell::exec`).
//! A partial shell port that guessed at those would change observable behavior.

use std::cell::RefCell;
use std::env;
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

const PIPE_DRAIN_GRACE_MS: u64 = 500;

thread_local! {
    /// Set by the runtime for the duration of one call. `code::map` checks it
    /// while waiting, which is what turns a TS AbortSignal into a real process
    /// group kill instead of a promise the caller walked away from.
    static CANCEL: RefCell<Option<Arc<AtomicBool>>> = const { RefCell::new(None) };
}

pub fn set_cancel(flag: Option<Arc<AtomicBool>>) {
    CANCEL.with(|cell| *cell.borrow_mut() = flag);
}

pub fn is_cancelled() -> bool {
    CANCEL.with(|cell| {
        cell.borrow()
            .as_ref()
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false)
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flavor {
    Posix,
    Pwsh,
}

#[derive(Clone, Debug)]
pub struct ShellTarget {
    pub name: String,
    pub executable: String,
    pub argv: Vec<String>,
    pub flavor: Flavor,
}

/// Same decision table as `tui/src/agent/shell-target.ts`.
pub fn target_for(name: &str) -> ShellTarget {
    let trimmed = name.trim();
    let bare = base_name(trimmed)
        .to_lowercase()
        .trim_end_matches(".exe")
        .to_string();
    let win = cfg!(windows);

    if bare == "cmd" {
        return ShellTarget {
            name: "cmd".into(),
            executable: if win {
                "cmd.exe".into()
            } else {
                trimmed.into()
            },
            argv: vec!["/d".into(), "/s".into(), "/c".into()],
            flavor: Flavor::Posix,
        };
    }
    if bare == "pwsh" || bare == "powershell" {
        let is_windows_powershell = bare == "powershell";
        return ShellTarget {
            name: if is_windows_powershell {
                "powershell".into()
            } else {
                "pwsh".into()
            },
            executable: if win && !trimmed.contains('/') && !trimmed.contains('\\') {
                if is_windows_powershell {
                    "powershell.exe".into()
                } else {
                    "pwsh.exe".into()
                }
            } else {
                trimmed.into()
            },
            argv: vec![
                "-NoProfile".into(),
                "-NoLogo".into(),
                "-NonInteractive".into(),
            ],
            flavor: Flavor::Pwsh,
        };
    }
    ShellTarget {
        name: if bare.is_empty() {
            trimmed.into()
        } else {
            bare
        },
        executable: trimmed.into(),
        argv: vec!["-c".into()],
        flavor: Flavor::Posix,
    }
}

fn base_name(path: &str) -> &str {
    match path.rfind(['/', '\\']) {
        Some(index) => &path[index + 1..],
        None => path,
    }
}

#[cfg(windows)]
fn probe_on_path(executable: &str, path: &str) -> bool {
    let wanted = executable.to_lowercase();
    path.split(';')
        .map(|dir| dir.trim().trim_matches('"'))
        .filter(|dir| !dir.is_empty())
        .any(|dir| {
            std::fs::read_dir(dir)
                .map(|entries| {
                    entries
                        .filter_map(Result::ok)
                        .any(|entry| entry.file_name().to_string_lossy().to_lowercase() == wanted)
                })
                .unwrap_or(false)
        })
}

#[cfg(windows)]
fn pick_windows_shell(path: &str) -> ShellTarget {
    let pwsh = env::var("WAW_PWSH_PATH").unwrap_or_default();
    if !pwsh.trim().is_empty() {
        return target_for(&pwsh);
    }
    if probe_on_path("pwsh.exe", path) {
        return target_for("pwsh");
    }
    if probe_on_path("powershell.exe", path) {
        return target_for("powershell");
    }
    target_for("cmd")
}

/// The shell in force for this process, mirroring `resolveShellTarget`.
pub fn resolve_target() -> ShellTarget {
    let preferred = env::var("WAW_SHELL_EXECUTABLE").unwrap_or_default();
    if !preferred.trim().is_empty() {
        return target_for(&preferred);
    }
    #[cfg(windows)]
    {
        let path = env::var("PATH").unwrap_or_default();
        return pick_windows_shell(&path);
    }
    #[cfg(not(windows))]
    {
        target_for("sh")
    }
}

pub fn shell_quote(value: &str, flavor: Flavor) -> String {
    if flavor == Flavor::Pwsh {
        if !value.chars().any(is_smart_quote) {
            return format!("'{}'", value.replace('\'', "''"));
        }
        let mut parts: Vec<String> = Vec::new();
        let mut run = String::new();
        let flush = |run: &mut String, parts: &mut Vec<String>| {
            if !run.is_empty() {
                parts.push(format!("'{}'", run.replace('\'', "''")));
                run.clear();
            }
        };
        for ch in value.chars() {
            if is_smart_quote(ch) {
                flush(&mut run, &mut parts);
                parts.push(format!("[char]0x{:04X}", ch as u32));
            } else {
                run.push(ch);
            }
        }
        flush(&mut run, &mut parts);
        if parts.is_empty() {
            return "('')".into();
        }
        format!("({})", parts.join(" + "))
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

fn is_smart_quote(ch: char) -> bool {
    matches!(
        ch,
        '\u{2018}'
            | '\u{2019}'
            | '\u{201A}'
            | '\u{201B}'
            | '\u{201C}'
            | '\u{201D}'
            | '\u{201E}'
            | '\u{201F}'
    )
}

fn encode_pwsh_command(command: &str) -> String {
    let wrapped = format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$ErrorActionPreference = 'Stop'\n{command}\nexit $LASTEXITCODE"
    );
    base64_utf16le(&wrapped)
}

fn base64_utf16le(text: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

pub(crate) fn build_command(
    command: &str,
    target: &ShellTarget,
    cwd: &str,
    env_path: Option<&str>,
    envs: Option<&[(String, String)]>,
) -> Command {
    let mut process = Command::new(&target.executable);
    process.args(&target.argv);
    if let Some(envs) = envs {
        process.envs(envs.iter().map(|(key, value)| (key, value)));
    }
    if target.flavor == Flavor::Pwsh {
        process
            .arg("-EncodedCommand")
            .arg(encode_pwsh_command(command));
    } else if target.name == "cmd" {
        // cmd /S strips the first and last quote; the outer pair is what
        // `shell:true` effectively supplies in the Node runner.
        process.arg(format!("\"{command}\""));
    } else {
        process.arg(command);
    }
    process
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(path) = env_path {
        process.env("PATH", path);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        process.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: sidecar shell invocations must never flash a console.
        process.creation_flags(0x0800_0000);
    }
    process
}

pub struct ShellRun {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub truncated: bool,
}

struct Stream {
    raw: String,
    dropped: usize,
}

pub(crate) fn fold_append(raw: &mut String, dropped: &mut usize, chunk: &str, keep: usize) {
    raw.push_str(chunk);
    if raw.len() <= keep {
        return;
    }
    let half = keep / 2;
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() <= keep {
        return;
    }
    let head: String = chars[..half].iter().collect();
    let tail: String = chars[chars.len() - half..].iter().collect();
    *dropped += chars.len() - keep;
    *raw = head + &tail;
}

fn read_stream<R: Read + Send + 'static>(mut reader: R, keep: usize, tx: mpsc::Sender<Stream>) {
    let mut raw = String::new();
    let mut dropped = 0usize;
    let mut buffer = [0u8; 16 * 1024];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(size) => {
                let chunk = String::from_utf8_lossy(&buffer[..size]);
                fold_append(&mut raw, &mut dropped, &chunk, keep);
            }
            Err(_) => break,
        }
    }
    let _ = tx.send(Stream { raw, dropped });
}

pub(crate) fn kill_tree(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    #[cfg(unix)]
    {
        // The child was spawned as its own process group; the negative pid
        // reaches a `tail -f` it left behind, which a plain child.kill misses.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGTERM);
        }
        thread::sleep(Duration::from_millis(100));
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill.exe")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// Run one foreground command through the resolved shell.
pub fn run(
    command: &str,
    cwd: &str,
    env_path: Option<&str>,
    timeout: Duration,
    max_output_chars: usize,
) -> ShellRun {
    let target = resolve_target();
    let mut process = build_command(command, &target, cwd, env_path, None);
    let mut child = match process.spawn() {
        Ok(child) => child,
        Err(_err) => {
            return ShellRun {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: None,
                timed_out: false,
                cancelled: false,
                truncated: false,
            }
        }
    };
    let pid = child.id();
    let raw_keep = std::cmp::max(4096, max_output_chars.saturating_mul(4));
    let (out_tx, out_rx) = mpsc::channel();
    let (err_tx, err_rx) = mpsc::channel();
    let out_thread = child
        .stdout
        .take()
        .map(|pipe| thread::spawn(move || read_stream(pipe, raw_keep, out_tx)));
    let err_thread = child
        .stderr
        .take()
        .map(|pipe| thread::spawn(move || read_stream(pipe, raw_keep, err_tx)));

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let mut cancelled = false;
    let mut exit_code = None;
    let stop = |child: &mut std::process::Child| {
        kill_tree(Some(pid));
        // Do not wait forever on grandchildren that escaped the group.
        let wait_until = Instant::now() + Duration::from_millis(PIPE_DRAIN_GRACE_MS);
        while Instant::now() < wait_until {
            if child.try_wait().ok().flatten().is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    };
    loop {
        if is_cancelled() {
            // The TS runner reports an abort as `timedOut`; keep that shape so
            // `code::map`/`web::fetch` return the same sentence they did before
            // the port. `web::search` uses the separate flag to mirror fetch's
            // AbortError instead.
            timed_out = true;
            cancelled = true;
            stop(&mut child);
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) if Instant::now() >= deadline => {
                timed_out = true;
                stop(&mut child);
                break;
            }
            Ok(None) => thread::sleep(Duration::from_millis(10)),
            Err(_) => break,
        }
    }

    let grace = Duration::from_millis(PIPE_DRAIN_GRACE_MS);
    let out = out_rx.recv_timeout(grace).unwrap_or(Stream {
        raw: String::new(),
        dropped: 0,
    });
    let err = err_rx.recv_timeout(grace).unwrap_or(Stream {
        raw: String::new(),
        dropped: 0,
    });
    if let Some(handle) = out_thread {
        if out.raw.is_empty() {
            let _ = handle.join();
        }
    }
    if let Some(handle) = err_thread {
        if err.raw.is_empty() {
            let _ = handle.join();
        }
    }

    let out_cap = cap_head_tail(&decode_shell_output(&out.raw), max_output_chars);
    let err_cap = cap_head_tail(&decode_shell_output(&err.raw), max_output_chars);
    let dropped_note = |dropped: usize| {
        if dropped > 0 {
            format!("… [{dropped} chars dropped] …\n")
        } else {
            String::new()
        }
    };
    ShellRun {
        stdout: format!("{}{}", dropped_note(out.dropped), out_cap.0),
        stderr: format!("{}{}", dropped_note(err.dropped), err_cap.0),
        exit_code,
        timed_out,
        cancelled,
        truncated: out.dropped > 0 || err.dropped > 0 || out_cap.1 || err_cap.1,
    }
}

fn unwrap_clixml(text: &str) -> String {
    if !text.contains("#< CLIXML") && !text.contains("<Objs") {
        return text.into();
    }
    let mut lines = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("<S") {
        let after = &rest[start..];
        let Some(open) = after.find('>') else { break };
        let body = &after[open + 1..];
        let Some(end) = body.find("</S>") else { break };
        lines.push(body[..end].to_string());
        rest = &body[end + 4..];
    }
    if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n")
    }
}

pub(crate) fn decode_shell_output(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let mut text = unwrap_clixml(raw);
    text = decode_x_escapes(&text);
    text = strip_ansi(&text);
    // `\r\n` is one line break; replacing every `\r` first would turn it into
    // two and add a blank line the TS decoder never emits.
    text = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let mut kept = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        let line = line.trim_end();
        if line.is_empty()
            && !(index > 0 && index + 1 < lines.len() && !lines[index + 1].is_empty())
        {
            continue;
        }
        kept.push(line);
    }
    kept.join("\n").trim().to_string()
}

fn decode_x_escapes(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'_' && i + 6 < bytes.len() && bytes[i + 1] == b'x' && bytes[i + 6] == b'_' {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 2..i + 6]) {
                if let Ok(code) = u32::from_str_radix(hex, 16) {
                    if let Some(ch) = char::from_u32(code) {
                        out.push(ch);
                        i += 7;
                        continue;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn strip_ansi(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        // The TS regex is ESC + `[` + params + final; a bare `[abc]` is text.
        if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            let mut j = i + 2;
            while j < bytes.len() && matches!(bytes[j], b'0'..=b'9' | b';' | b'?') {
                j += 1;
            }
            while j < bytes.len() && (b' '..=b'/').contains(&bytes[j]) {
                j += 1;
            }
            if j < bytes.len() && (b'@'..=b'~').contains(&bytes[j]) {
                i = j + 1;
                continue;
            }
        }
        let ch = text[i..].chars().next().unwrap_or('\u{FFFD}');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// JS `slice` counts UTF-16 code units. Rust strings cannot hold a lone
/// surrogate, so a boundary that lands inside one keeps the whole character;
/// ordinary text (including CJK, one unit per char) is exact.
fn utf16_slice(text: &str, start: usize, end: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for ch in text.chars() {
        let width = ch.len_utf16();
        if units >= start && units + width <= end {
            out.push(ch);
        }
        units += width;
        if units >= end {
            break;
        }
    }
    out
}

pub fn prefix_utf16(text: &str, cap: usize) -> String {
    utf16_slice(text, 0, cap)
}

pub(crate) fn tail_cap(text: &str, cap: usize) -> (String, bool) {
    let length = utf16_len(text);
    if length <= cap {
        return (text.into(), false);
    }
    let marker = format!("… [{} chars dropped] …\n", length - cap);
    let mut out = marker;
    out.push_str(&utf16_slice(text, length - cap, length));
    (out, true)
}

pub(crate) fn cap_head_tail(text: &str, cap: usize) -> (String, bool) {
    let length = utf16_len(text);
    if length <= cap {
        return (text.into(), false);
    }
    let marker = |dropped: usize| format!("\n… [{dropped} chars truncated] …\n");
    let budget = cap.saturating_sub(utf16_len(&marker(9_999_999)));
    let head = (budget * 6).div_ceil(10);
    let tail = budget - head;
    let dropped = length.saturating_sub(budget);
    let mut out = utf16_slice(text, 0, head);
    out.push_str(&marker(dropped));
    if tail > 0 {
        out.push_str(&utf16_slice(text, length.saturating_sub(tail), length));
    }
    (out, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_for_both_flavors() {
        assert_eq!(shell_quote("a'b", Flavor::Posix), "'a'\\''b'");
        assert_eq!(shell_quote("a'b", Flavor::Pwsh), "'a''b'");
    }

    #[test]
    fn quotes_pwsh_unicode_smart_quotes_as_char_expressions() {
        assert_eq!(shell_quote("\u{2018}", Flavor::Pwsh), "([char]0x2018)");
        assert_eq!(
            shell_quote("a\u{2019}b", Flavor::Pwsh),
            "('a' + [char]0x2019 + 'b')"
        );
        assert_eq!(
            shell_quote("a\u{201A}b", Flavor::Pwsh),
            "('a' + [char]0x201A + 'b')"
        );
        assert_eq!(
            shell_quote("a\u{201B}b", Flavor::Pwsh),
            "('a' + [char]0x201B + 'b')"
        );
        assert_eq!(
            shell_quote("a\u{201C}b", Flavor::Pwsh),
            "('a' + [char]0x201C + 'b')"
        );
        assert_eq!(
            shell_quote("a\u{201D}b", Flavor::Pwsh),
            "('a' + [char]0x201D + 'b')"
        );
        assert_eq!(
            shell_quote("a\u{201E}b", Flavor::Pwsh),
            "('a' + [char]0x201E + 'b')"
        );
        assert_eq!(
            shell_quote("a\u{201F}b", Flavor::Pwsh),
            "('a' + [char]0x201F + 'b')"
        );
        assert_eq!(
            shell_quote("a'\u{2019}b", Flavor::Pwsh),
            "('a''' + [char]0x2019 + 'b')"
        );
        // Smart quotes are ordinary characters to a POSIX shell.
        assert_eq!(shell_quote("a\u{2019}b", Flavor::Posix), "'a\u{2019}b'");
    }

    #[test]
    fn decodes_clixml_and_ansi() {
        let raw = "#< CLIXML\r\n<Objs><S S=\"x\">red _x001B_[31m_x0041_</S></Objs>";
        assert_eq!(decode_shell_output(raw), "red A");
    }

    #[test]
    fn caps_head_and_tail() {
        let text = "a".repeat(100);
        let (out, cut) = cap_head_tail(&text, 40);
        assert!(cut);
        assert!(out.contains("chars truncated"));
        assert!(out.starts_with("a"));
        assert!(out.ends_with("a"));
    }

    #[test]
    fn target_matches_ts_names() {
        assert_eq!(target_for("sh").name, "sh");
        assert_eq!(target_for("pwsh").flavor, Flavor::Pwsh);
        assert_eq!(target_for("cmd").argv, vec!["/d", "/s", "/c"]);
    }

    #[test]
    fn runs_and_kills_a_foreground_command() {
        let ok_cmd = if cfg!(windows) {
            "Write-Output 'hello'"
        } else {
            "printf 'hello\\n'"
        };
        let sleep_cmd = if cfg!(windows) {
            "Start-Sleep -Seconds 5"
        } else {
            "sleep 5"
        };
        let ok = run(ok_cmd, ".", None, Duration::from_secs(5), 1024);
        assert!(!ok.timed_out);
        assert_eq!(ok.exit_code, Some(0));
        assert_eq!(ok.stdout, "hello");

        let started = Instant::now();
        let timeout = run(sleep_cmd, ".", None, Duration::from_millis(200), 1024);
        assert!(timeout.timed_out);
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn cancellation_kills_the_foreground_command() {
        let flag = Arc::new(AtomicBool::new(false));
        set_cancel(Some(flag.clone()));
        let setter = {
            let flag = flag.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(100));
                flag.store(true, Ordering::SeqCst);
            })
        };
        let started = Instant::now();
        let result = run("sleep 5", ".", None, Duration::from_secs(10), 1024);
        set_cancel(None);
        setter.join().unwrap();
        assert!(result.timed_out);
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
