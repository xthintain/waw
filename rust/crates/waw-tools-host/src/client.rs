//! The sidecar connection: lazy spawn, framed RPC, timeouts, cancellation.
//!
//! One child per host, spawned on the first request and respawned after an
//! exit. Every request carries a fresh UUID and the token that was passed to
//! the child as `--token`; responses are matched by id, so a slow call cannot
//! block a fast one and replies may arrive out of order. A child exit (or a
//! fatal frame error) rejects every pending call immediately.
//!
//! This module implements execution only. Approval, deny-lists, platform
//! policy and path checks stay in the host policy layer; the client will run
//! whatever name the caller hands it, exactly like the TS port.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};
use uuid::Uuid;
use waw_contracts::tools::CallToolResult;

use crate::cancel::CancellationToken;
use crate::catalog::HelloSnapshot;
use crate::error::HostError;
use crate::frame::{decode_frame, encode_frame};

/// Default per-request timeout, matching `DEFAULT_TIMEOUT_MS` in the TS host.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);

type PendingSender = oneshot::Sender<Result<WireResponse, HostError>>;
type PendingMap = HashMap<String, PendingSender>;

#[derive(Debug, Serialize)]
struct WireRequest<'a> {
    id: &'a str,
    method: &'a str,
    token: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    params: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
struct WireResponse {
    #[serde(default)]
    id: String,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    result: Option<Value>,
    #[serde(default)]
    error: Option<String>,
}

/// How one `call` should execute.
#[derive(Debug, Clone)]
pub struct CallOptions {
    /// Directory the tool treats as its workspace.
    pub workspace_root: PathBuf,
    /// Conversation id, forwarded only when present and non-empty.
    pub session_id: Option<String>,
    /// Extra host data a tool needs (`skill::read`, `llm::list_models`, ...).
    pub host: Option<Value>,
    /// Request budget; the timeout message quotes this in whole milliseconds.
    pub timeout: Duration,
    /// Abort handle. Cancelling mid-call sends `cancel` and keeps waiting for
    /// the sidecar's answer, mirroring the TS client.
    pub cancel: Option<CancellationToken>,
}

impl CallOptions {
    pub fn new(workspace_root: impl Into<PathBuf>) -> Self {
        Self {
            workspace_root: workspace_root.into(),
            session_id: None,
            host: None,
            timeout: DEFAULT_TIMEOUT,
            cancel: None,
        }
    }

    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn with_session(mut self, session_id: impl Into<String>) -> Self {
        self.session_id = Some(session_id.into());
        self
    }

    pub fn with_host(mut self, host: Value) -> Self {
        self.host = Some(host);
        self
    }

    pub fn with_cancel(mut self, cancel: CancellationToken) -> Self {
        self.cancel = Some(cancel);
        self
    }
}

/// A handle to the `native/waw-tools` sidecar.
///
/// `available()` is a pure check of the resolved path; it never spawns. The
/// first `hello` / `ping` / `call` / `request` spawns the child, and an exited
/// child is replaced on the next request.
#[derive(Debug, Clone)]
pub struct WawToolsHost {
    inner: Arc<HostInner>,
}

#[derive(Debug)]
struct HostInner {
    binary: Option<PathBuf>,
    connection: AsyncMutex<Option<Arc<Connection>>>,
    /// Last successful `hello`, exposed through [`WawToolsHost::catalog`].
    catalog: Mutex<Option<HelloSnapshot>>,
    reason: Mutex<String>,
}

impl WawToolsHost {
    /// Build a host around an explicit binary path (or `None` to stay
    /// unavailable, leaving TS handlers in charge).
    pub fn new(binary: Option<PathBuf>) -> Self {
        let reason = if binary.is_some() {
            String::new()
        } else {
            "waw-tools binary not found".to_string()
        };
        Self {
            inner: Arc::new(HostInner {
                binary,
                connection: AsyncMutex::new(None),
                catalog: Mutex::new(None),
                reason: Mutex::new(reason),
            }),
        }
    }

    /// Build a host using [`crate::discovery::resolve_waw_tools_binary`].
    pub fn discover() -> Self {
        Self::new(crate::discovery::resolve_waw_tools_binary())
    }

    /// Whether a binary was resolved. Does not prove the child can start.
    pub fn available(&self) -> bool {
        self.inner.binary.is_some()
    }

    /// The configured binary path, if any.
    pub fn binary(&self) -> Option<&Path> {
        self.inner.binary.as_deref()
    }

    /// Why the host is unavailable, or the last child-exit reason.
    pub fn unavailable_reason(&self) -> String {
        self.inner
            .reason
            .lock()
            .map(|reason| reason.clone())
            .unwrap_or_default()
    }

    /// The most recent `hello` snapshot, if `hello` has succeeded.
    pub fn catalog(&self) -> Option<HelloSnapshot> {
        self.inner
            .catalog
            .lock()
            .ok()
            .and_then(|catalog| catalog.clone())
    }

    /// Ask the sidecar for its execution surface and cache the snapshot.
    ///
    /// The reply has 39 names in the current build; the other 82 frozen
    /// catalogue entries stay in TypeScript (AUDIT A-04). Do not confuse this
    /// with the model-facing catalogue.
    pub async fn hello(&self, timeout: Duration) -> Result<HelloSnapshot, HostError> {
        let value = self.request("hello", None, timeout, None).await?;
        let snapshot: HelloSnapshot = serde_json::from_value(value).map_err(|error| {
            HostError::Transport(format!(
                "waw-tools hello returned an invalid result: {error}"
            ))
        })?;
        if let Ok(mut catalog) = self.inner.catalog.lock() {
            *catalog = Some(snapshot.clone());
        }
        Ok(snapshot)
    }

    /// Liveness check (`{"pong": true}`).
    pub async fn ping(&self, timeout: Duration) -> Result<Value, HostError> {
        self.request("ping", None, timeout, None).await
    }

    /// Run one tool by name. The definition still comes from the TS registry;
    /// this only changes where the call executes.
    pub async fn call(
        &self,
        name: &str,
        args: Value,
        options: CallOptions,
    ) -> Result<CallToolResult, HostError> {
        let mut params = serde_json::Map::new();
        params.insert("name".to_string(), Value::String(name.to_string()));
        params.insert("args".to_string(), args);
        params.insert(
            "workspaceRoot".to_string(),
            Value::String(options.workspace_root.to_string_lossy().into_owned()),
        );
        if let Some(session_id) = options.session_id.filter(|id| !id.is_empty()) {
            params.insert("sessionId".to_string(), Value::String(session_id));
        }
        if let Some(host) = options.host {
            params.insert("host".to_string(), host);
        }
        let response = self
            .perform(
                "call",
                Some(Value::Object(params)),
                options.timeout,
                options.cancel.as_ref(),
            )
            .await?;
        let value = decode_response("call", response)?;
        call_tool_result(name, value)
    }

    /// Send an arbitrary RPC method (`ping`, `hello`, `shell.start`, ...).
    pub async fn request(
        &self,
        method: &str,
        params: Option<Value>,
        timeout: Duration,
        cancel: Option<&CancellationToken>,
    ) -> Result<Value, HostError> {
        let response = self.perform(method, params, timeout, cancel).await?;
        decode_response(method, response)
    }

    /// Ask the sidecar to stop one in-flight call. The pending call still
    /// resolves through its own response or timeout; this only sets the
    /// sidecar's cancellation flag. A no-op when no child is running.
    pub async fn cancel(&self, request_id: &str) -> Result<(), HostError> {
        let connection = self.inner.connection.lock().await.clone();
        match connection {
            Some(connection) if !connection.is_closed() => connection.send_cancel(request_id),
            _ => Ok(()),
        }
    }

    /// Close the current child, failing every pending call. The next request
    /// spawns a fresh one.
    pub async fn close(&self) {
        let connection = self.inner.connection.lock().await.take();
        if let Some(connection) = connection {
            connection.close(HostError::Closed);
        }
    }

    async fn connection(&self) -> Result<Arc<Connection>, HostError> {
        let Some(binary) = self.inner.binary.clone() else {
            return Err(HostError::Unavailable(self.unavailable_reason()));
        };
        let mut slot = self.inner.connection.lock().await;
        if let Some(connection) = slot.as_ref() {
            if !connection.is_closed() {
                return Ok(connection.clone());
            }
        }
        *slot = None;
        match Connection::spawn(&binary, Arc::downgrade(&self.inner)) {
            Ok(connection) => {
                *slot = Some(connection.clone());
                Ok(connection)
            }
            Err(error) => {
                set_reason(&self.inner, error.to_string());
                Err(error)
            }
        }
    }

    /// Send one request and settle it by id, timeout, or child exit.
    async fn perform(
        &self,
        method: &str,
        params: Option<Value>,
        timeout: Duration,
        cancel: Option<&CancellationToken>,
    ) -> Result<WireResponse, HostError> {
        if cancel.is_some_and(CancellationToken::is_cancelled) {
            return Err(HostError::Aborted);
        }

        let connection = self.connection().await?;
        let request_id = Uuid::new_v4().to_string();
        let body = serde_json::to_vec(&WireRequest {
            id: &request_id,
            method,
            token: &connection.token,
            params,
        })
        .map_err(|error| HostError::Transport(error.to_string()))?;
        let frame = encode_frame(&body)?;

        if connection.is_closed() {
            return Err(HostError::Closed);
        }
        let (sender, mut receiver) = oneshot::channel::<Result<WireResponse, HostError>>();
        connection.insert_pending(request_id.clone(), sender);
        // Enqueueing is synchronous and cancel-safe: the writer task always
        // finishes a frame it started, so an abort or timeout can never split a
        // header/body pair and desynchronize the sidecar's stdin.
        if let Err(error) = connection.enqueue_frame(frame) {
            connection.take_pending(&request_id);
            return Err(error);
        }
        // A child that died between spawn and enqueue would otherwise leave
        // this request waiting for its full timeout: the reader already drained
        // the map it saw empty.
        if connection.is_closed() && connection.take_pending(&request_id).is_some() {
            return Err(HostError::Closed);
        }

        // Cancellation only sends `cancel`; it never settles the request early,
        // so the model still sees the sidecar's result or the timeout sentence.
        let cancel_task = cancel.filter(|token| !token.is_cancelled()).map(|token| {
            let connection = connection.clone();
            let request_id = request_id.clone();
            let token = token.clone();
            tokio::spawn(async move {
                token.cancelled().await;
                let _ = connection.send_cancel(&request_id);
            })
        });

        let timeout_ms = timeout.as_millis() as u64;
        let deadline = tokio::time::sleep(timeout);
        tokio::pin!(deadline);
        let settled = tokio::select! {
            response = &mut receiver => Settled::Response(match response {
                Ok(response) => response,
                Err(_) => Err(HostError::Closed),
            }),
            _ = &mut deadline => {
                // Claiming the pending entry decides the race with a response
                // that may have been read at the same instant.
                Settled::Timeout {
                    claimed: connection.take_pending(&request_id).is_some(),
                }
            }
        };
        if let Some(task) = cancel_task {
            task.abort();
        }

        match settled {
            Settled::Response(response) => response,
            Settled::Timeout { claimed: true } => {
                let _ = connection.send_cancel(&request_id);
                Err(HostError::Timeout {
                    request_id,
                    method: method.to_string(),
                    timeout_ms,
                })
            }
            // The reader already matched the response and is about to deliver
            // it; prefer it over a timeout that lost the race.
            Settled::Timeout { claimed: false } => match receiver.await {
                Ok(response) => response,
                Err(_) => Err(HostError::Closed),
            },
        }
    }
}

#[derive(Debug)]
enum Settled {
    Response(Result<WireResponse, HostError>),
    Timeout { claimed: bool },
}

/// One child process and its correlation state.
#[derive(Debug)]
struct Connection {
    /// Token passed to the child and echoed in every request.
    token: String,
    /// Whole frames, in write order. The writer task owns the actual pipe so a
    /// dropped future can never leave half a frame behind.
    writer: mpsc::UnboundedSender<Vec<u8>>,
    pending: Mutex<PendingMap>,
    closed: AtomicBool,
    /// Signalled by `close`; the reaper kills the child and reaps it.
    shutdown: Mutex<Option<oneshot::Sender<()>>>,
}

impl Connection {
    fn spawn(binary: &Path, host: Weak<HostInner>) -> Result<Arc<Self>, HostError> {
        let token = Uuid::new_v4().to_string();
        let mut command = Command::new(binary);
        command
            .arg("--token")
            .arg(&token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command
            .spawn()
            .map_err(|error| HostError::Spawn(error.to_string()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| HostError::Spawn("stdin pipe unavailable".to_string()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostError::Spawn("stdout pipe unavailable".to_string()))?;
        let stderr = child.stderr.take();
        let (shutdown_tx, shutdown_rx) = oneshot::channel();
        let (writer_tx, writer_rx) = mpsc::unbounded_channel();
        let connection = Arc::new(Self {
            token,
            writer: writer_tx,
            pending: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
            shutdown: Mutex::new(Some(shutdown_tx)),
        });
        tokio::spawn(read_stdout(connection.clone(), stdout));
        tokio::spawn(write_stdin(Arc::downgrade(&connection), stdin, writer_rx));
        if let Some(stderr) = stderr {
            tokio::spawn(drain_stderr(stderr));
        }
        tokio::spawn(reap_child(connection.clone(), child, shutdown_rx, host));
        Ok(connection)
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    fn pending(&self) -> MutexGuard<'_, PendingMap> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn insert_pending(&self, request_id: String, sender: PendingSender) {
        self.pending().insert(request_id, sender);
    }

    fn take_pending(&self, request_id: &str) -> Option<PendingSender> {
        self.pending().remove(request_id)
    }

    /// Match a reply by id; unknown or already-settled ids are dropped.
    fn dispatch(&self, response: WireResponse) {
        let sender = self.take_pending(&response.id);
        if let Some(sender) = sender {
            let _ = sender.send(Ok(response));
        }
    }

    /// Fail every pending call. First message wins; later writes are no-ops
    /// because the map is empty by then.
    fn fail_all(&self, error: HostError) {
        self.closed.store(true, Ordering::SeqCst);
        let senders: Vec<PendingSender> =
            self.pending().drain().map(|(_, sender)| sender).collect();
        for sender in senders {
            let _ = sender.send(Err(error.clone()));
        }
    }

    fn enqueue_frame(&self, frame: Vec<u8>) -> Result<(), HostError> {
        if self.is_closed() {
            return Err(HostError::Closed);
        }
        self.writer.send(frame).map_err(|_| HostError::Closed)
    }

    fn send_cancel(&self, request_id: &str) -> Result<(), HostError> {
        if self.is_closed() {
            return Err(HostError::Closed);
        }
        let id = Uuid::new_v4().to_string();
        let body = serde_json::to_vec(&WireRequest {
            id: &id,
            method: "cancel",
            token: &self.token,
            params: Some(serde_json::json!({ "id": request_id })),
        })
        .map_err(|error| HostError::Transport(error.to_string()))?;
        let frame = encode_frame(&body)?;
        self.enqueue_frame(frame)
    }

    fn close(&self, error: HostError) {
        self.fail_all(error);
        if let Ok(mut slot) = self.shutdown.lock() {
            if let Some(sender) = slot.take() {
                let _ = sender.send(());
            }
        }
    }
}

async fn read_stdout(connection: Arc<Connection>, mut stdout: ChildStdout) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        match stdout.read(&mut chunk).await {
            Ok(0) => {
                connection.fail_all(HostError::StdoutEnded);
                return;
            }
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                loop {
                    match decode_frame(&mut buffer) {
                        Ok(Some(body)) => match serde_json::from_slice::<WireResponse>(&body) {
                            Ok(response) => connection.dispatch(response),
                            // A body that is not JSON cannot be matched to a
                            // request; the caller's timeout is the way out.
                            Err(_) => continue,
                        },
                        Ok(None) => break,
                        Err(error) => {
                            connection.fail_all(error.into());
                            return;
                        }
                    }
                }
            }
            Err(error) => {
                connection.fail_all(HostError::Transport(error.to_string()));
                return;
            }
        }
    }
}

/// Owns the child's stdin. Every frame is written to completion before the
/// next one starts; dropping a caller never truncates a frame. A failed write
/// fails all pending calls, and the loop ends when the connection (and with it
/// every sender) is dropped.
async fn write_stdin(
    connection: Weak<Connection>,
    mut stdin: ChildStdin,
    mut frames: mpsc::UnboundedReceiver<Vec<u8>>,
) {
    while let Some(frame) = frames.recv().await {
        let written = async {
            stdin.write_all(&frame).await?;
            stdin.flush().await
        }
        .await;
        if let Err(error) = written {
            if let Some(connection) = connection.upgrade() {
                connection.fail_all(HostError::Transport(error.to_string()));
            }
            return;
        }
    }
}

/// The sidecar logs structured JSON on stderr; draining it keeps the pipe from
/// filling without turning sidecar diagnostics into host output.
async fn drain_stderr(mut stderr: ChildStderr) {
    let mut chunk = [0u8; 4096];
    loop {
        match stderr.read(&mut chunk).await {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
    }
}

async fn reap_child(
    connection: Arc<Connection>,
    mut child: Child,
    shutdown: oneshot::Receiver<()>,
    host: Weak<HostInner>,
) {
    let status = tokio::select! {
        status = child.wait() => status,
        _ = shutdown => {
            let _ = child.start_kill();
            child.wait().await
        }
    };
    let reason = match status {
        Ok(status) => format!("waw-tools exited ({})", exit_label(&status)),
        Err(error) => format!("waw-tools wait failed: {error}"),
    };
    if let Some(inner) = host.upgrade() {
        set_reason(&inner, reason);
    }
    connection.fail_all(HostError::Closed);
}

fn exit_label(status: &std::process::ExitStatus) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(signal) = status.signal() {
            return signal.to_string();
        }
    }
    status
        .code()
        .map(|code| code.to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

fn set_reason(inner: &HostInner, reason: String) {
    if let Ok(mut slot) = inner.reason.lock() {
        *slot = reason;
    }
}

fn decode_response(method: &str, response: WireResponse) -> Result<Value, HostError> {
    if response.ok {
        return Ok(response.result.unwrap_or(Value::Null));
    }
    let message = response
        .error
        .filter(|message| !message.is_empty())
        .unwrap_or_else(|| format!("{method} failed"));
    Err(HostError::Remote(message))
}

fn call_tool_result(name: &str, value: Value) -> Result<CallToolResult, HostError> {
    if !value.is_object() {
        return Err(HostError::NonObjectResult {
            name: name.to_string(),
        });
    }
    if !value.get("content").is_some_and(Value::is_array) {
        return Err(HostError::MissingContent {
            name: name.to_string(),
        });
    }
    serde_json::from_value(value).map_err(|error| {
        HostError::Transport(format!(
            "waw-tools {name} returned an invalid result: {error}"
        ))
    })
}
