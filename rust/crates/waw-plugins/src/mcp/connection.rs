//! Process-backed MCP client lifecycle.
//!
//! One [`McpConnection`] owns one child process, speaks newline-delimited
//! JSON-RPC 2.0 on its stdin/stdout, and settles requests by id, timeout,
//! peer exit, or explicit shutdown. This is the Rust equivalent of the
//! TypeScript `StdioClientTransport` + `Client` pair, narrowed to what the
//! plugin hub uses: `initialize`, `tools/list`, `tools/call`, `close`.
//!
//! Process boundary guarantees:
//!
//! - `shell = false` and an explicit environment: the SDK's inherited
//!   allow-list plus the server's own `env`, never the whole parent
//!   environment.
//! - `kill_on_drop`, a 10 MiB line cap, a connect/request timeout, and a
//!   graceful stdin close followed by a kill after the grace period.
//! - Any peer exit fails every pending call with
//!   `MCP error -32000: Connection closed`, the message the SDK surfaces.
//! - The Rust side never reads or evaluates the plugin's JavaScript; only the
//!   child process does.

use std::collections::{BTreeMap, HashMap};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};
use waw_contracts::tools::CallToolResult;

use super::config::McpServerConfig;
use super::error::McpError;
use super::protocol::{
    error_response, initialize_params, notification_message, parse_call_result, parse_incoming,
    parse_initialize, parse_tool_list, request_message, Incoming, InitializeOutcome, McpTool,
    CALL_TOOL_METHOD, INITIALIZED_NOTIFICATION, INITIALIZE_METHOD, LIST_TOOLS_METHOD,
    METHOD_NOT_FOUND,
};
use super::McpClient;
use crate::runtime::spawn_failure_reason;

/// Default connect/request budget, matching `MCP_CONNECT_TIMEOUT_MS`'s default.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

/// Default wait between stdin EOF and SIGKILL.
pub const DEFAULT_SHUTDOWN_GRACE: Duration = Duration::from_secs(2);

/// Environment variables the MCP SDK inherits by default.
#[cfg(windows)]
const DEFAULT_INHERITED_ENV_VARS: &[&str] = &[
    "APPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "PATH",
    "PROCESSOR_ARCHITECTURE",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "USERNAME",
    "USERPROFILE",
    "PROGRAMFILES",
];

/// Environment variables the MCP SDK inherits by default.
#[cfg(not(windows))]
const DEFAULT_INHERITED_ENV_VARS: &[&str] = &["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];

type PendingSender = oneshot::Sender<Result<Value, McpError>>;
type PendingMap = HashMap<u64, PendingSender>;

/// Options for [`McpConnection::connect`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpConnectOptions {
    /// Budget for the handshake and for each request.
    pub timeout: Duration,
    /// Maximum newline-delimited message size (SDK default: 10 MiB).
    pub max_message_bytes: usize,
    /// How long a child may take to exit after stdin closes before it is
    /// killed.
    pub grace: Duration,
}

impl Default for McpConnectOptions {
    fn default() -> Self {
        Self {
            timeout: DEFAULT_TIMEOUT,
            max_message_bytes: super::protocol::DEFAULT_MAX_MESSAGE_BYTES,
            grace: DEFAULT_SHUTDOWN_GRACE,
        }
    }
}

impl McpConnectOptions {
    /// Read `MCP_CONNECT_TIMEOUT_MS` like the Node client
    /// (`Number(raw)`, finite and > 0, else 120 000).
    pub fn from_env() -> Self {
        let mut options = Self::default();
        if let Ok(raw) = std::env::var("MCP_CONNECT_TIMEOUT_MS") {
            if let Ok(milliseconds) = raw.trim().parse::<f64>() {
                if milliseconds.is_finite() && milliseconds > 0.0 {
                    options.timeout = Duration::from_millis(milliseconds as u64);
                }
            }
        }
        options
    }
}

/// How the child process ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExitInfo {
    pub code: Option<i32>,
    pub success: bool,
}

impl From<std::process::ExitStatus> for ExitInfo {
    fn from(status: std::process::ExitStatus) -> Self {
        Self {
            code: status.code(),
            success: status.success(),
        }
    }
}

/// One running MCP server.
pub struct McpConnection {
    server: String,
    timeout: Duration,
    max_message_bytes: usize,
    grace: Duration,
    writer: mpsc::UnboundedSender<WriterCommand>,
    shared: Arc<Shared>,
    next_id: AtomicU64,
    closer: Mutex<Option<Closer>>,
    initialize: Mutex<Option<InitializeOutcome>>,
}

enum WriterCommand {
    Frame(Vec<u8>),
    Close,
}

struct Closer {
    shutdown: oneshot::Sender<()>,
    stdin_closed: oneshot::Receiver<()>,
    exited: oneshot::Receiver<()>,
}

struct Shared {
    pending: Mutex<PendingMap>,
    closed: AtomicBool,
    exit: Mutex<Option<ExitInfo>>,
}

impl Shared {
    fn new() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
            exit: Mutex::new(None),
        }
    }

    fn pending(&self) -> MutexGuard<'_, PendingMap> {
        lock(&self.pending)
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// Fail every pending call and refuse new ones. First message wins.
    fn close_with(&self, error: McpError) {
        self.closed.store(true, Ordering::SeqCst);
        let senders: Vec<PendingSender> =
            self.pending().drain().map(|(_, sender)| sender).collect();
        for sender in senders {
            let _ = sender.send(Err(error.clone()));
        }
    }

    fn settle(&self, id: u64, outcome: Result<Value, super::protocol::RpcFailure>) {
        if let Some(sender) = self.pending().remove(&id) {
            let result = outcome.map_err(|failure| McpError::Rpc {
                code: failure.code,
                message: failure.message,
            });
            let _ = sender.send(result);
        }
    }
}

impl McpConnection {
    /// Spawn the server and complete the MCP handshake.
    ///
    /// The returned connection is ready for `tools/list` / `tools/call`. A
    /// failed handshake kills the child before the error is returned, so a
    /// bad plugin never leaves an orphan process behind.
    pub async fn connect(
        config: McpServerConfig,
        options: McpConnectOptions,
    ) -> Result<Self, McpError> {
        let command = config.command.trim().to_string();
        if command.is_empty() {
            return Err(McpError::EmptyCommand);
        }
        let environment = merged_environment(config.env.as_ref());
        let mut command_builder = Command::new(&command);
        if let Some(args) = &config.args {
            command_builder.args(args);
        }
        command_builder.env_clear();
        for (key, value) in &environment {
            command_builder.env(key, value);
        }
        command_builder
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);
        let mut child = command_builder.spawn().map_err(|error| McpError::Spawn {
            server: config.name.clone(),
            reason: spawn_failure_reason(&command, &environment, &error),
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| McpError::Io("stdin pipe unavailable".to_string()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| McpError::Io("stdout pipe unavailable".to_string()))?;

        let shared = Arc::new(Shared::new());
        let (writer, writer_rx) = mpsc::unbounded_channel();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let (exited_tx, exited_rx) = oneshot::channel();
        let (stdin_closed_tx, stdin_closed_rx) = oneshot::channel();

        tokio::spawn(read_stdout(
            shared.clone(),
            stdout,
            options.max_message_bytes,
            writer.clone(),
        ));
        tokio::spawn(write_stdin(
            stdin,
            writer_rx,
            shared.clone(),
            Some(stdin_closed_tx),
        ));
        tokio::spawn(reap_child(
            child,
            shared.clone(),
            shutdown_rx,
            exited_tx,
            options.grace,
        ));

        let connection = Self {
            server: config.name,
            timeout: options.timeout,
            max_message_bytes: options.max_message_bytes,
            grace: options.grace,
            writer,
            shared,
            next_id: AtomicU64::new(1),
            closer: Mutex::new(Some(Closer {
                shutdown: shutdown_tx,
                stdin_closed: stdin_closed_rx,
                exited: exited_rx,
            })),
            initialize: Mutex::new(None),
        };

        match connection.handshake().await {
            Ok(outcome) => {
                *lock(&connection.initialize) = Some(outcome);
                Ok(connection)
            }
            Err(error) => {
                let _ = connection.shutdown().await;
                Err(error)
            }
        }
    }

    /// The name this server was configured with.
    pub fn server_name(&self) -> &str {
        &self.server
    }

    /// The negotiation result, once the handshake has completed.
    pub fn initialize_outcome(&self) -> Option<InitializeOutcome> {
        lock(&self.initialize).clone()
    }

    /// How the child ended, if it has.
    pub fn exit_info(&self) -> Option<ExitInfo> {
        *lock(&self.shared.exit)
    }

    /// Whether the connection can no longer carry requests.
    pub fn is_closed(&self) -> bool {
        self.shared.is_closed()
    }

    /// The per-request budget.
    pub fn timeout(&self) -> Duration {
        self.timeout
    }

    /// Ask the server for its tools. The raw `inputSchema` is preserved.
    pub async fn list_tools(&self) -> Result<Vec<McpTool>, McpError> {
        let value = self
            .request(LIST_TOOLS_METHOD, Some(json!({})), self.timeout)
            .await?;
        parse_tool_list(value)
    }

    /// Call one tool and normalize the result into the frozen shape.
    pub async fn call_tool(
        &self,
        name: &str,
        arguments: Value,
    ) -> Result<CallToolResult, McpError> {
        let arguments = if arguments.is_null() {
            json!({})
        } else {
            arguments
        };
        let params = json!({ "name": name, "arguments": arguments });
        let value = self
            .request(CALL_TOOL_METHOD, Some(params), self.timeout)
            .await?;
        parse_call_result(value)
    }

    /// Close stdin, wait for a clean exit, then kill after the grace period.
    /// The second call is a no-op.
    pub async fn shutdown(&self) -> Result<(), McpError> {
        let closer = lock(&self.closer).take();
        let Some(closer) = closer else {
            return Ok(());
        };
        let already_closed = self.shared.is_closed();
        self.shared.close_with(McpError::ConnectionClosed);
        let _ = self.writer.send(WriterCommand::Close);
        if !already_closed {
            // Let the writer drop stdin so the server sees EOF before the
            // grace timer starts. If it already ended, this resolves at once.
            let _ = tokio::time::timeout(Duration::from_secs(1), closer.stdin_closed).await;
        }
        let _ = closer.shutdown.send(());
        let wait = self.grace.saturating_add(Duration::from_secs(5));
        match tokio::time::timeout(wait, closer.exited).await {
            Ok(Ok(())) | Ok(Err(_)) => Ok(()),
            Err(_) => Err(McpError::ShutdownTimeout {
                server: self.server.clone(),
                grace_ms: self.grace.as_millis() as u64,
            }),
        }
    }

    async fn handshake(&self) -> Result<InitializeOutcome, McpError> {
        let value = self
            .request(INITIALIZE_METHOD, Some(initialize_params()), self.timeout)
            .await?;
        let outcome = parse_initialize(value)?;
        self.notify(INITIALIZED_NOTIFICATION)?;
        Ok(outcome)
    }

    fn notify(&self, method: &str) -> Result<(), McpError> {
        if self.shared.is_closed() {
            return Err(McpError::ConnectionClosed);
        }
        let mut frame = serde_json::to_vec(&notification_message(method, None))
            .map_err(|error| McpError::Io(error.to_string()))?;
        frame.push(b'\n');
        if frame.len() > self.max_message_bytes {
            return Err(McpError::BufferTooLarge {
                max: self.max_message_bytes,
            });
        }
        self.writer
            .send(WriterCommand::Frame(frame))
            .map_err(|_| McpError::ConnectionClosed)
    }

    /// Send one request and settle it by response, timeout, or peer exit.
    async fn request(
        &self,
        method: &str,
        params: Option<Value>,
        timeout: Duration,
    ) -> Result<Value, McpError> {
        if self.shared.is_closed() {
            return Err(McpError::ConnectionClosed);
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let mut frame = serde_json::to_vec(&request_message(id, method, params))
            .map_err(|error| McpError::Io(error.to_string()))?;
        frame.push(b'\n');
        if frame.len() > self.max_message_bytes {
            return Err(McpError::BufferTooLarge {
                max: self.max_message_bytes,
            });
        }

        let (sender, mut receiver) = oneshot::channel();
        self.shared.pending().insert(id, sender);
        if self.writer.send(WriterCommand::Frame(frame)).is_err() {
            self.shared.pending().remove(&id);
            return Err(McpError::ConnectionClosed);
        }
        // A child that died between the closed check and enqueue would
        // otherwise wait out its whole timeout.
        if self.shared.is_closed() && self.shared.pending().remove(&id).is_some() {
            return Err(McpError::ConnectionClosed);
        }

        let deadline = tokio::time::sleep(timeout);
        tokio::pin!(deadline);
        tokio::select! {
            response = &mut receiver => match response {
                Ok(result) => result,
                Err(_) => Err(McpError::ConnectionClosed),
            },
            _ = &mut deadline => {
                // Claiming the pending entry decides the race with a response
                // that may have been read at the same instant.
                if self.shared.pending().remove(&id).is_some() {
                    Err(McpError::Timeout {
                        method: method.to_string(),
                        timeout_ms: timeout.as_millis() as u64,
                    })
                } else {
                    match receiver.await {
                        Ok(result) => result,
                        Err(_) => Err(McpError::ConnectionClosed),
                    }
                }
            }
        }
    }
}

impl McpClient for McpConnection {
    fn server_name(&self) -> &str {
        McpConnection::server_name(self)
    }

    fn list_tools(&self) -> super::BoxFuture<'_, Result<Vec<McpTool>, McpError>> {
        Box::pin(async move { McpConnection::list_tools(self).await })
    }

    fn call_tool<'a>(
        &'a self,
        name: &'a str,
        arguments: Value,
    ) -> super::BoxFuture<'a, Result<CallToolResult, McpError>> {
        Box::pin(async move { McpConnection::call_tool(self, name, arguments).await })
    }

    fn close(&self) -> super::BoxFuture<'_, Result<(), McpError>> {
        Box::pin(async move { McpConnection::shutdown(self).await })
    }
}

impl Drop for McpConnection {
    fn drop(&mut self) {
        let _ = self.writer.send(WriterCommand::Close);
        self.shared.close_with(McpError::ConnectionClosed);
        if let Ok(mut slot) = self.closer.lock() {
            if let Some(closer) = slot.take() {
                // The reaper waits the grace period and then kills the child;
                // `kill_on_drop` covers runtime teardown as a last resort.
                let _ = closer.shutdown.send(());
            }
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The SDK's inherited variables from the current process, skipping bash
/// function exports (`() { ... }`) that cannot be passed as real variables.
fn inherited_environment() -> BTreeMap<String, String> {
    let mut environment = BTreeMap::new();
    for key in DEFAULT_INHERITED_ENV_VARS {
        if let Ok(value) = std::env::var(key) {
            if !value.starts_with("()") {
                environment.insert((*key).to_string(), value);
            }
        }
    }
    environment
}

/// Allow-list plus the server's own variables (server wins).
fn merged_environment(extra: Option<&BTreeMap<String, String>>) -> BTreeMap<String, String> {
    let mut environment = inherited_environment();
    if let Some(extra) = extra {
        for (key, value) in extra {
            environment.insert(key.clone(), value.clone());
        }
    }
    environment
}

enum LineError {
    TooLarge,
    Io(String),
}

/// Read one newline-delimited message without ever buffering more than
/// `max` bytes. A partial line at EOF is discarded, like the SDK buffer that
/// is cleared when the transport closes.
async fn read_line_bounded<R>(reader: &mut R, max: usize) -> Result<Option<Vec<u8>>, LineError>
where
    R: AsyncBufRead + Unpin,
{
    let mut line = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|error| LineError::Io(error.to_string()))?;
        if available.is_empty() {
            return Ok(None);
        }
        if let Some(position) = available.iter().position(|byte| *byte == b'\n') {
            line.extend_from_slice(&available[..position]);
            reader.consume(position + 1);
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Ok(Some(line));
        }
        line.extend_from_slice(available);
        let consumed = available.len();
        reader.consume(consumed);
        if line.len() > max {
            return Err(LineError::TooLarge);
        }
    }
}

async fn read_stdout(
    shared: Arc<Shared>,
    stdout: ChildStdout,
    max_message_bytes: usize,
    writer: mpsc::UnboundedSender<WriterCommand>,
) {
    let mut reader = BufReader::new(stdout);
    loop {
        match read_line_bounded(&mut reader, max_message_bytes).await {
            Ok(Some(line)) => {
                if line.is_empty() {
                    continue;
                }
                match parse_incoming(&line) {
                    Ok(Incoming::Response { id, outcome }) => shared.settle(id, outcome),
                    Ok(Incoming::ServerRequest { id, .. }) => {
                        let response = error_response(id, METHOD_NOT_FOUND, "Method not found");
                        if let Ok(mut frame) = serde_json::to_vec(&response) {
                            frame.push(b'\n');
                            let _ = writer.send(WriterCommand::Frame(frame));
                        }
                    }
                    Ok(Incoming::Ignored) => {}
                    Err(message) => {
                        shared.close_with(McpError::Protocol(message));
                        let _ = writer.send(WriterCommand::Close);
                        return;
                    }
                }
            }
            Ok(None) => {
                shared.close_with(McpError::ConnectionClosed);
                return;
            }
            Err(LineError::TooLarge) => {
                shared.close_with(McpError::BufferTooLarge {
                    max: max_message_bytes,
                });
                let _ = writer.send(WriterCommand::Close);
                return;
            }
            Err(LineError::Io(message)) => {
                shared.close_with(McpError::Io(message));
                return;
            }
        }
    }
}

/// Owns the child's stdin. Frames are written whole; `Close` (or the sender
/// being dropped) flush-and-drops the pipe so the server sees EOF.
async fn write_stdin(
    mut stdin: ChildStdin,
    mut commands: mpsc::UnboundedReceiver<WriterCommand>,
    shared: Arc<Shared>,
    close_ack: Option<oneshot::Sender<()>>,
) {
    let mut close_ack = close_ack;
    loop {
        match commands.recv().await {
            Some(WriterCommand::Frame(frame)) => {
                let written: std::io::Result<()> = async {
                    stdin.write_all(&frame).await?;
                    stdin.flush().await
                }
                .await;
                if let Err(error) = written {
                    shared.close_with(McpError::Io(error.to_string()));
                    if let Some(ack) = close_ack.take() {
                        let _ = ack.send(());
                    }
                    return;
                }
            }
            Some(WriterCommand::Close) | None => {
                let _ = stdin.flush().await;
                if let Some(ack) = close_ack.take() {
                    let _ = ack.send(());
                }
                return;
            }
        }
    }
}

async fn reap_child(
    mut child: Child,
    shared: Arc<Shared>,
    mut shutdown: oneshot::Receiver<()>,
    exited: oneshot::Sender<()>,
    grace: Duration,
) {
    let status = tokio::select! {
        status = child.wait() => status,
        _ = &mut shutdown => {
            match tokio::time::timeout(grace, child.wait()).await {
                Ok(status) => status,
                Err(_) => {
                    let _ = child.start_kill();
                    child.wait().await
                }
            }
        }
    };
    if let Ok(mut slot) = shared.exit.lock() {
        *slot = status.ok().map(ExitInfo::from);
    }
    shared.close_with(McpError::ConnectionClosed);
    let _ = exited.send(());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inherited_allow_list_contains_path_but_not_arbitrary_variables() {
        assert!(DEFAULT_INHERITED_ENV_VARS.contains(&"PATH"));
        #[cfg(not(windows))]
        assert!(DEFAULT_INHERITED_ENV_VARS.contains(&"HOME"));
        #[cfg(windows)]
        assert!(DEFAULT_INHERITED_ENV_VARS.contains(&"SYSTEMROOT"));
        assert!(!DEFAULT_INHERITED_ENV_VARS.contains(&"WAW_SECRET_TOKEN"));
    }

    #[test]
    fn server_environment_overrides_the_allow_list() {
        let mut extra = BTreeMap::new();
        extra.insert("WAW_PLUGIN_MODE".to_string(), "test".to_string());
        let merged = merged_environment(Some(&extra));
        assert_eq!(
            merged.get("WAW_PLUGIN_MODE").map(String::as_str),
            Some("test")
        );
        // PATH is always present on the test host; the override wins when set.
        let mut override_path = BTreeMap::new();
        override_path.insert("PATH".to_string(), "/custom".to_string());
        assert_eq!(
            merged_environment(Some(&override_path))
                .get("PATH")
                .map(String::as_str),
            Some("/custom")
        );
    }

    #[test]
    fn options_read_the_connect_timeout_like_the_node_client() {
        // The default is pinned without touching process env.
        assert_eq!(McpConnectOptions::default().timeout, DEFAULT_TIMEOUT);
        assert_eq!(
            McpConnectOptions::default().max_message_bytes,
            super::super::protocol::DEFAULT_MAX_MESSAGE_BYTES
        );
    }
}
