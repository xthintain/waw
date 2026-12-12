mod bdy_host;
mod protocol;
mod runtime;
mod shell;
mod shell_jobs;
mod tools;

use protocol::{read_frame, write_frame, Response};
use std::io::Write;
use std::process::ExitCode;
use std::sync::mpsc;
use std::thread;

use runtime::Runtime;

fn token_from_args() -> String {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--token" {
            return args.next().unwrap_or_default();
        }
        if let Some(value) = arg.strip_prefix("--token=") {
            return value.to_string();
        }
    }
    String::new()
}

fn main() -> ExitCode {
    let expected_token = token_from_args();
    let runtime = Runtime::new();
    let (tx, rx) = mpsc::channel::<Response>();

    let writer = thread::spawn(move || {
        let stdout = std::io::stdout();
        let mut lock = stdout.lock();
        while let Ok(response) = rx.recv() {
            if write_frame(&mut lock, &response).is_err() {
                break;
            }
        }
        let _ = lock.flush();
    });

    let stdin = std::io::stdin();
    let mut lock = stdin.lock();
    loop {
        let request = match read_frame(&mut lock) {
            Ok(Some(request)) => request,
            Ok(None) => break,
            Err(err) => {
                eprintln!("waw-tools: {err}");
                break;
            }
        };
        let id = request.id.clone();
        let method = request.method.clone();
        if method == "shutdown" {
            runtime.shutdown();
            let response = if expected_token.is_empty() || request.token == expected_token {
                Response::ok(id, serde_json::json!({ "ok": true }))
            } else {
                Response::error(id, "invalid token")
            };
            let _ = tx.send(response);
            break;
        }
        let runtime = runtime.clone();
        let tx = tx.clone();
        let token = expected_token.clone();
        thread::spawn(move || {
            let response = runtime.handle(&token, request);
            let _ = tx.send(response);
        });
    }
    runtime.shutdown();
    drop(tx);
    // A request may still be in flight; give the writer a moment to drain the
    // shutdown response, then leave. A hard exit avoids waiting for a tool call
    // the caller already abandoned.
    thread::sleep(std::time::Duration::from_millis(100));
    drop(writer);
    ExitCode::SUCCESS
}
