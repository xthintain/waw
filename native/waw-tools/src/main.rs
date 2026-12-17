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

/// Handle the `shutdown` control frame: validate the token BEFORE stopping
/// background jobs, then acknowledge and signal the loop to exit.
fn handle_shutdown(
    runtime: &Runtime,
    expected_token: &str,
    request: protocol::Request,
) -> (Response, bool) {
    let id = request.id;
    if !expected_token.is_empty() && request.token != expected_token {
        return (Response::error(id, "invalid token"), false);
    }
    runtime.shutdown();
    (Response::ok(id, serde_json::json!({ "ok": true })), true)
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
        let method = request.method.clone();
        if method == "shutdown" {
            let (response, should_exit) = handle_shutdown(&runtime, &expected_token, request);
            let _ = tx.send(response);
            if should_exit {
                break;
            }
            continue;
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

#[cfg(test)]
mod tests {
    use super::*;
    use protocol::Request;
    use serde_json::json;

    fn shutdown_request(token: &str) -> Request {
        Request {
            id: "shutdown-1".to_string(),
            method: "shutdown".to_string(),
            token: token.to_string(),
            params: json!({}),
        }
    }

    #[test]
    fn shutdown_rejects_a_bad_token_without_exiting() {
        let runtime = Runtime::new();
        let (response, should_exit) =
            handle_shutdown(&runtime, "secret", shutdown_request("wrong"));
        assert!(!should_exit);
        assert!(!response.ok);
        assert_eq!(response.error.as_deref(), Some("invalid token"));
        assert_eq!(response.id, "shutdown-1");
    }

    #[test]
    fn shutdown_acks_and_exits_with_the_matching_token() {
        let runtime = Runtime::new();
        let (response, should_exit) =
            handle_shutdown(&runtime, "secret", shutdown_request("secret"));
        assert!(should_exit);
        assert!(response.ok);
        assert_eq!(response.id, "shutdown-1");
        assert_eq!(response.result, Some(json!({ "ok": true })));
    }

    #[test]
    fn shutdown_accepts_an_empty_configured_token() {
        let runtime = Runtime::new();
        let (response, should_exit) = handle_shutdown(&runtime, "", shutdown_request(""));
        assert!(should_exit);
        assert!(response.ok);
    }
}
