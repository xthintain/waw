#![allow(dead_code)]

//! Deterministic fakes for `waw-agent` integration tests.

use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};

use futures_core::Stream;
use serde_json::Value;
use waw_agent::{
    iso8601_ms, BoxFuture, Cancellation, CheckpointStatus, Clock, EventSink, ExecutionRoots, Llm,
    LlmError, LlmEventStream, LlmRequest, LlmStreamItem, RetryPolicy, RunCheckpoint, RunPorts,
    RunRequest, SessionStore, StoreError, ToolCall, ToolError, ToolExecutor, Workspace,
    WorkspaceError,
};
use waw_contracts::{AgentStreamEvent, CallToolResult, LlmMessage, ToolContent, ToolDefinition};

// ---------------------------------------------------------------------------
// Event capture
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
pub struct CaptureSink {
    events: Arc<Mutex<Vec<AgentStreamEvent>>>,
}

impl CaptureSink {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn as_sink(&self) -> Arc<dyn EventSink> {
        Arc::new(self.clone())
    }

    pub fn events(&self) -> Vec<AgentStreamEvent> {
        self.events.lock().unwrap().clone()
    }

    pub fn is_empty(&self) -> bool {
        self.events.lock().unwrap().is_empty()
    }
}

impl EventSink for CaptureSink {
    fn emit(&self, event: AgentStreamEvent) {
        self.events.lock().unwrap().push(event);
    }
}

pub fn count_events(
    events: &[AgentStreamEvent],
    predicate: impl Fn(&AgentStreamEvent) -> bool,
) -> usize {
    events.iter().filter(|event| predicate(event)).count()
}

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct TestClock {
    now: Arc<AtomicU64>,
}

impl TestClock {
    pub fn at(milliseconds: u64) -> Self {
        Self {
            now: Arc::new(AtomicU64::new(milliseconds)),
        }
    }
}

impl Clock for TestClock {
    fn now_ms(&self) -> u64 {
        self.now.load(Ordering::SeqCst)
    }

    fn sleep(&self, _delay_ms: u64, _cancel: Cancellation) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

// ---------------------------------------------------------------------------
// Scripted LLM
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub enum Script {
    /// Stream these items immediately.
    Items(Vec<Result<LlmStreamItem, LlmError>>),
    /// Return `Pending` on the first poll, then stream the items.
    PendingThen(Vec<Result<LlmStreamItem, LlmError>>),
    /// Stream `index` items, park one poll (self-waking), then stream the rest.
    PendingAt(usize, Vec<Result<LlmStreamItem, LlmError>>),
}

struct VecStream {
    items: VecDeque<Result<LlmStreamItem, LlmError>>,
    pause_at: Option<usize>,
    paused: bool,
    yielded: usize,
}

impl Stream for VecStream {
    type Item = Result<LlmStreamItem, LlmError>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        if let Some(item) = this.items.pop_front() {
            if !this.paused && this.pause_at == Some(this.yielded) {
                this.paused = true;
                this.items.push_front(item);
                cx.waker().wake_by_ref();
                return Poll::Pending;
            }
            this.yielded += 1;
            return Poll::Ready(Some(item));
        }
        Poll::Ready(None)
    }
}

#[derive(Clone)]
pub struct ScriptedLlm {
    scripts: Arc<Mutex<VecDeque<Script>>>,
    calls: Arc<AtomicUsize>,
    requests: Arc<Mutex<Vec<LlmRequest>>>,
}

impl ScriptedLlm {
    pub fn new(scripts: Vec<Script>) -> Self {
        Self {
            scripts: Arc::new(Mutex::new(scripts.into())),
            calls: Arc::new(AtomicUsize::new(0)),
            requests: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    pub fn requests(&self) -> Vec<LlmRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl Llm for ScriptedLlm {
    fn stream(
        &self,
        request: LlmRequest,
        _cancel: Cancellation,
    ) -> BoxFuture<'static, Result<LlmEventStream, LlmError>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.requests.lock().unwrap().push(request);
        let script = self.scripts.lock().unwrap().pop_front();
        Box::pin(async move {
            let (items, pause_at) = match script {
                Some(Script::Items(items)) => (items, None),
                Some(Script::PendingThen(items)) => (items, Some(0)),
                Some(Script::PendingAt(index, items)) => (items, Some(index)),
                None => (Vec::new(), None),
            };
            let stream: LlmEventStream = Box::pin(VecStream {
                items: items.into(),
                pause_at,
                paused: false,
                yielded: 0,
            });
            Ok(stream)
        })
    }
}

pub fn text(chunk: &str) -> Result<LlmStreamItem, LlmError> {
    Ok(LlmStreamItem::Text(chunk.to_string()))
}

pub fn thinking(chunk: &str) -> Result<LlmStreamItem, LlmError> {
    Ok(LlmStreamItem::Thinking(chunk.to_string()))
}

pub fn call(call_id: &str, tool: &str, args: Value) -> Result<LlmStreamItem, LlmError> {
    Ok(LlmStreamItem::ToolCall {
        tool: tool.to_string(),
        call_id: call_id.to_string(),
        args,
    })
}

pub fn finish(reason: &str) -> Result<LlmStreamItem, LlmError> {
    Ok(LlmStreamItem::Finish {
        stop_reason: Some(reason.to_string()),
        end: None,
    })
}

pub fn retryable_error(message: &str) -> Result<LlmStreamItem, LlmError> {
    Err(LlmError::retryable(message))
}

pub fn permanent_error(message: &str) -> Result<LlmStreamItem, LlmError> {
    Err(LlmError::permanent(message))
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

#[derive(Clone)]
pub struct FakeTools {
    calls: Arc<Mutex<Vec<ToolCall>>>,
    result: Arc<Mutex<Result<CallToolResult, ToolError>>>,
}

impl Default for FakeTools {
    fn default() -> Self {
        Self::returning(text_result("ok"))
    }
}

impl FakeTools {
    pub fn returning(result: CallToolResult) -> Self {
        Self {
            calls: Arc::new(Mutex::new(Vec::new())),
            result: Arc::new(Mutex::new(Ok(result))),
        }
    }

    pub fn failing(message: &str) -> Self {
        Self {
            calls: Arc::new(Mutex::new(Vec::new())),
            result: Arc::new(Mutex::new(Err(ToolError::new(message)))),
        }
    }

    pub fn calls(&self) -> Vec<ToolCall> {
        self.calls.lock().unwrap().clone()
    }
}

impl ToolExecutor for FakeTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        Vec::new()
    }

    fn call(
        &self,
        call: ToolCall,
        _cancel: Cancellation,
    ) -> BoxFuture<'static, Result<CallToolResult, ToolError>> {
        self.calls.lock().unwrap().push(call);
        let result = self.result.lock().unwrap().clone();
        Box::pin(async move { result })
    }
}

pub fn text_result(text: &str) -> CallToolResult {
    CallToolResult {
        content: vec![ToolContent::Text {
            text: text.to_string(),
        }],
        is_error: None,
        hooks: None,
    }
}

// ---------------------------------------------------------------------------
// Store / workspace
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
pub struct FakeStore {
    pub messages: Arc<Mutex<Vec<Vec<LlmMessage>>>>,
    pub checkpoints: Arc<Mutex<Vec<RunCheckpoint>>>,
}

impl FakeStore {
    pub fn checkpoints(&self) -> Vec<RunCheckpoint> {
        self.checkpoints.lock().unwrap().clone()
    }

    pub fn statuses(&self) -> Vec<CheckpointStatus> {
        self.checkpoints
            .lock()
            .unwrap()
            .iter()
            .map(|checkpoint| checkpoint.status)
            .collect()
    }
}

impl SessionStore for FakeStore {
    fn save_messages(
        &self,
        _user_id: String,
        _session_id: String,
        messages: Vec<LlmMessage>,
    ) -> BoxFuture<'static, Result<(), StoreError>> {
        let captured = Arc::clone(&self.messages);
        Box::pin(async move {
            captured.lock().unwrap().push(messages);
            Ok(())
        })
    }

    fn save_checkpoint(
        &self,
        checkpoint: RunCheckpoint,
    ) -> BoxFuture<'static, Result<(), StoreError>> {
        let captured = Arc::clone(&self.checkpoints);
        Box::pin(async move {
            captured.lock().unwrap().push(checkpoint);
            Ok(())
        })
    }
}

#[derive(Clone, Default)]
pub struct FakeWorkspace;

impl Workspace for FakeWorkspace {
    fn resolve(
        &self,
        _user_id: String,
        _session_id: String,
    ) -> BoxFuture<'static, Result<ExecutionRoots, WorkspaceError>> {
        Box::pin(async { Ok(ExecutionRoots::default()) })
    }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

pub fn ports_with(
    llm: Arc<ScriptedLlm>,
    tools: Arc<FakeTools>,
    clock: TestClock,
    store: FakeStore,
) -> RunPorts {
    RunPorts {
        llm,
        tools,
        sessions: Arc::new(store),
        workspace: Arc::new(FakeWorkspace),
        clock: Arc::new(clock),
    }
}

pub fn default_ports(llm: Arc<ScriptedLlm>) -> RunPorts {
    ports_with(
        llm,
        Arc::new(FakeTools::default()),
        TestClock::at(1_700_000_000_000),
        FakeStore::default(),
    )
}

pub fn request(
    request_id: &str,
    user_id: &str,
    session_id: &str,
    input: &str,
    delivery: Option<Arc<dyn EventSink>>,
) -> RunRequest {
    RunRequest {
        request_id: request_id.to_string(),
        user_id: user_id.to_string(),
        session_id: session_id.to_string(),
        input: input.to_string(),
        history: Vec::new(),
        model: None,
        reasoning_effort: None,
        system_prompt: None,
        limit_tokens: None,
        threshold_tokens: None,
        compaction: None,
        action_queue: None,
        retry: RetryPolicy {
            attempts: 0,
            ..RetryPolicy::default()
        },
        delivery,
    }
}

// ---------------------------------------------------------------------------
// Executors
// ---------------------------------------------------------------------------

/// Poll a future once. The noop waker is enough: fakes wake or complete
/// synchronously and the tests drive the remaining polls explicitly.
pub fn poll_once<F: Future>(future: Pin<&mut F>) -> Poll<F::Output> {
    let waker = Waker::noop();
    let mut context = Context::from_waker(waker);
    future.poll(&mut context)
}

pub fn block_on<F: Future>(future: F) -> F::Output {
    let waker = Waker::noop();
    let mut context = Context::from_waker(waker);
    let mut future = std::pin::pin!(future);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(output) => return output,
            Poll::Pending => std::thread::yield_now(),
        }
    }
}

pub fn started_iso() -> String {
    iso8601_ms(1_700_000_000_000)
}
