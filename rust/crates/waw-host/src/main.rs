//! Host binary.
//!
//! Default: the HTTP/SSE host (port 5191 unless `--port` / `WAW_TUI_HOST_PORT`
//! says otherwise). `--stdio` runs the newline-delimited JSON host instead, for
//! a parent that speaks `HostInbound` / `HostOutbound` directly.
//!
//! Nothing here is wired into deployment yet: the Node host keeps 5191 until a
//! later phase replaces it (SPEC §C8.3, TASK §Batch 1).

use std::process::ExitCode;

use waw_host::{run, run_stdio, HostConfig, NoopBackend};

#[tokio::main]
async fn main() -> ExitCode {
    let mut standard_args = Vec::new();
    let mut stdio = false;
    for arg in std::env::args().skip(1) {
        if arg == "--stdio" {
            stdio = true;
        } else {
            standard_args.push(arg);
        }
    }

    let config = match HostConfig::from_env().apply_args(standard_args) {
        Ok(config) => config,
        Err(message) => {
            eprintln!("[tui-host] {message}");
            return ExitCode::FAILURE;
        }
    };

    let outcome: Result<(), String> = if stdio {
        run_stdio(tokio::io::stdin(), tokio::io::stdout(), NoopBackend)
            .await
            .map_err(|error| error.to_string())
    } else {
        run(config).await.map_err(|error| error.to_string())
    };

    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("[tui-host] {message}");
            ExitCode::FAILURE
        }
    }
}
