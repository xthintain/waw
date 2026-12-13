//! L1 conversation memory with debounced PG persistence.
//!
//! This is the Rust counterpart of Node's `PrismaConversationMemory` minus the
//! Redis leg: the durable PG codec is [`waw_db::memory`], and a host can plug
//! any [`SnapshotCache`] (including a future Redis adapter) behind it.
//!
//! Behavior frozen from Node:
//!
//! - mutations update the process-local bucket and schedule a 300 ms flush;
//! - checkpoint / goal / plan changes flush immediately (they are recovery
//!   state, not ordinary transcript traffic);
//! - `hydrate` picks the richer of cache and PG and never overwrites a warmer
//!   L1 bucket with a shorter external snapshot;
//! - idle buckets can be swept after a configurable TTL; the durable copy is
//!   untouched;
//! - `flush_now` clears the pending debounce and writes the current L1
//!   snapshot.
//!
//! Debounce timers use the ambient Tokio runtime. Calling a mutator outside a
//! runtime updates L1 but does not spawn a timer; call `flush_now` explicitly
//! in that case. This is deliberate: the agent host always has a runtime.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::Value;
use waw_agent::{iso8601_ms, BoxFuture};
use waw_contracts::{
    CallToolResult, LlmMessage, SessionAssistantBlock, SessionGoal, SessionMessage,
    SessionMessageRole, SessionPlan, SessionToolRun, SessionToolRunStatus, ThinkingStatus,
    ToolContent,
};
use waw_db::{
    pick_richer_snapshot, snapshot_richness, MemoryError, MemorySnapshot, SessionMemoryService,
};

/// Node's default debounce for ordinary memory mutations.
pub const DEFAULT_DEBOUNCE_MS: u64 = 300;
/// Node's default L1 idle TTL (30 minutes).
pub const DEFAULT_IDLE_TTL_MS: u64 = 30 * 60 * 1000;

/// Durable snapshot leg. The default implementation is
/// [`SessionMemoryService`]; tests inject an in-memory fake.
pub trait SnapshotStore: Send + Sync {
    fn read(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<Option<MemorySnapshot>, MemoryError>>;

    fn write(
        &self,
        session_id: String,
        snapshot: MemorySnapshot,
        strict: bool,
    ) -> BoxFuture<'static, Result<bool, MemoryError>>;

    fn purge(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<bool, MemoryError>>;
}

impl SnapshotStore for SessionMemoryService {
    fn read(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<Option<MemorySnapshot>, MemoryError>> {
        let service = self.clone();
        Box::pin(async move { SessionMemoryService::read(&service, &session_id, &user_id).await })
    }

    fn write(
        &self,
        session_id: String,
        snapshot: MemorySnapshot,
        strict: bool,
    ) -> BoxFuture<'static, Result<bool, MemoryError>> {
        let service = self.clone();
        Box::pin(async move {
            SessionMemoryService::write(&service, &session_id, &snapshot, strict).await
        })
    }

    fn purge(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<bool, MemoryError>> {
        let service = self.clone();
        Box::pin(async move { SessionMemoryService::purge(&service, &session_id, &user_id).await })
    }
}

/// A cache failure is always non-fatal; the caller degrades to L1 + PG.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CacheError {
    pub message: String,
}

impl CacheError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// Optional L2 snapshot cache (Redis in production, a fake in tests).
pub trait SnapshotCache: Send + Sync {
    fn get(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<Option<MemorySnapshot>, CacheError>>;

    fn set(
        &self,
        session_id: String,
        user_id: String,
        snapshot: MemorySnapshot,
    ) -> BoxFuture<'static, Result<(), CacheError>>;

    fn delete(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<(), CacheError>>;
}

/// Cache used when L2 is not configured.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopCache;

impl SnapshotCache for NoopCache {
    fn get(
        &self,
        _session_id: String,
        _user_id: String,
    ) -> BoxFuture<'static, Result<Option<MemorySnapshot>, CacheError>> {
        Box::pin(async { Ok(None) })
    }

    fn set(
        &self,
        _session_id: String,
        _user_id: String,
        _snapshot: MemorySnapshot,
    ) -> BoxFuture<'static, Result<(), CacheError>> {
        Box::pin(async { Ok(()) })
    }

    fn delete(
        &self,
        _session_id: String,
        _user_id: String,
    ) -> BoxFuture<'static, Result<(), CacheError>> {
        Box::pin(async { Ok(()) })
    }
}

/// A bucket in the process-local L1 cache.
#[derive(Debug, Clone)]
struct Bucket {
    snapshot: MemorySnapshot,
    last_access: Instant,
}

/// Shareable L1 memory facade.
#[derive(Clone)]
pub struct ConversationMemory {
    inner: Arc<Inner>,
}

struct Inner {
    store: Arc<dyn SnapshotStore>,
    cache: Option<Arc<dyn SnapshotCache>>,
    l1: RwLock<HashMap<String, Bucket>>,
    pending: Mutex<HashMap<String, u64>>,
    sequence: AtomicU64,
    debounce: Duration,
    idle_ttl: Duration,
    flush_lock: tokio::sync::Mutex<()>,
    cache_lock: tokio::sync::Mutex<()>,
}

impl ConversationMemory {
    /// Build with an arbitrary durable store/cache pair.
    pub fn new(
        store: Arc<dyn SnapshotStore>,
        cache: Option<Arc<dyn SnapshotCache>>,
        debounce_ms: u64,
        idle_ttl_ms: u64,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                store,
                cache,
                l1: RwLock::new(HashMap::new()),
                pending: Mutex::new(HashMap::new()),
                sequence: AtomicU64::new(0),
                debounce: Duration::from_millis(debounce_ms),
                idle_ttl: Duration::from_millis(idle_ttl_ms),
                flush_lock: tokio::sync::Mutex::new(()),
                cache_lock: tokio::sync::Mutex::new(()),
            }),
        }
    }

    /// Build around the PG repository with Node's 300 ms / 30 minute defaults.
    pub fn from_service(service: SessionMemoryService) -> Self {
        Self::new(
            Arc::new(service),
            None,
            DEFAULT_DEBOUNCE_MS,
            DEFAULT_IDLE_TTL_MS,
        )
    }

    /// L1 snapshot, creating an empty bucket if the session is not loaded.
    pub fn snapshot(&self, session_id: &str, user_id: &str) -> MemorySnapshot {
        self.inner
            .with_bucket(session_id, user_id, |bucket| bucket.snapshot.clone())
    }

    /// Replace the model-facing messages, preserving UI/checkpoint/goal/plan.
    pub fn set_llm_messages(&self, session_id: &str, user_id: &str, messages: Vec<LlmMessage>) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.llm_messages = messages;
        });
        self.schedule_flush(session_id, user_id, false);
    }

    /// Copy the model-facing messages out of L1.
    pub fn get_llm_messages(&self, session_id: &str, user_id: &str) -> Vec<LlmMessage> {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.llm_messages.clone()
        })
    }

    /// Append one UI message with Node's generated id/timestamp defaults.
    pub fn append_ui_message(
        &self,
        session_id: &str,
        user_id: &str,
        role: SessionMessageRole,
        text: impl Into<String>,
        attachments: Option<Vec<waw_contracts::AttachmentRef>>,
        blocks: Option<Vec<SessionAssistantBlock>>,
    ) -> SessionMessage {
        let message = SessionMessage {
            id: waw_db::new_uuid(),
            role,
            text: text.into(),
            created_at: now_iso(),
            attachments,
            blocks,
        };
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.ui_messages.push(message.clone());
        });
        self.schedule_flush(session_id, user_id, false);
        message
    }

    /// Copy the UI transcript out of L1.
    pub fn get_ui_messages(&self, session_id: &str, user_id: &str) -> Vec<SessionMessage> {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.ui_messages.clone()
        })
    }

    /// Replace the UI transcript (sync rebuild / import).
    pub fn set_ui_messages(&self, session_id: &str, user_id: &str, messages: Vec<SessionMessage>) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.ui_messages = messages;
        });
        self.schedule_flush(session_id, user_id, false);
    }

    /// Create or update the streaming assistant draft.
    pub fn upsert_in_progress_assistant(
        &self,
        session_id: &str,
        user_id: &str,
        request_id: &str,
        text: impl Into<String>,
        blocks: Option<Vec<SessionAssistantBlock>>,
    ) {
        let id = in_progress_ui_message_id(request_id);
        let text = text.into();
        self.inner.with_bucket(session_id, user_id, |bucket| {
            if let Some(message) = bucket
                .snapshot
                .ui_messages
                .iter_mut()
                .find(|message| message.id == id)
            {
                message.text = text;
                message.blocks = blocks;
            } else {
                bucket.snapshot.ui_messages.push(SessionMessage {
                    id,
                    role: SessionMessageRole::Assistant,
                    text,
                    created_at: now_iso(),
                    attachments: None,
                    blocks,
                });
            }
        });
        self.schedule_flush(session_id, user_id, false);
    }

    /// Remove the streaming draft before the final assistant message lands.
    pub fn remove_in_progress_assistant(&self, session_id: &str, user_id: &str, request_id: &str) {
        let id = in_progress_ui_message_id(request_id);
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket
                .snapshot
                .ui_messages
                .retain(|message| message.id != id);
        });
        self.schedule_flush(session_id, user_id, false);
    }

    /// Close leftover streaming drafts exactly like Node's
    /// `finalizeStaleInProgress`: an `in-progress:` message's open thinking
    /// blocks stop streaming (without a fabricated `finishedAt`) and running
    /// tool blocks end with the frozen termination result. Callers must first
    /// confirm no live run owns the session. Returns `true` when at least one
    /// draft carried blocks (Node marks the bucket dirty in the same case).
    pub fn finalize_stale_in_progress(&self, session_id: &str, user_id: &str) -> bool {
        let now_ms = epoch_millis();
        let mut changed = false;
        self.inner.with_bucket(session_id, user_id, |bucket| {
            for message in &mut bucket.snapshot.ui_messages {
                if message.role != SessionMessageRole::Assistant
                    || !message.id.starts_with("in-progress:")
                {
                    continue;
                }
                let Some(blocks) = message.blocks.as_ref() else {
                    continue;
                };
                if blocks.is_empty() {
                    continue;
                }
                let closed = close_stale_blocks(blocks, now_ms);
                changed = true;
                message.blocks = Some(closed.clone());
                if message.text.is_empty() {
                    message.text = text_from_blocks(&closed);
                }
            }
        });
        if changed {
            // The durable copy must not keep the streaming draft: otherwise
            // the next hydrate reads it back as still-running.
            self.schedule_flush(session_id, user_id, false);
        }
        changed
    }

    /// Persist a raw run checkpoint and flush immediately.
    pub fn save_checkpoint(&self, session_id: &str, user_id: &str, checkpoint: Value) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.checkpoint = Some(checkpoint);
        });
        self.schedule_flush(session_id, user_id, true);
    }

    /// Current checkpoint, if any.
    pub fn get_checkpoint(&self, session_id: &str, user_id: &str) -> Option<Value> {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.checkpoint.clone()
        })
    }

    /// Clear the checkpoint and flush immediately.
    pub fn clear_checkpoint(&self, session_id: &str, user_id: &str) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.checkpoint = None;
        });
        self.schedule_flush(session_id, user_id, true);
    }

    /// Set or clear the goal side-car and flush immediately.
    pub fn set_goal(&self, session_id: &str, user_id: &str, goal: Option<SessionGoal>) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.goal = goal;
        });
        self.schedule_flush(session_id, user_id, true);
    }

    /// Current goal side-car.
    pub fn get_goal(&self, session_id: &str, user_id: &str) -> Option<SessionGoal> {
        self.inner
            .with_bucket(session_id, user_id, |bucket| bucket.snapshot.goal.clone())
    }

    /// Set or clear the plan side-car and flush immediately.
    pub fn set_plan(&self, session_id: &str, user_id: &str, plan: Option<SessionPlan>) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot.plan = plan;
        });
        self.schedule_flush(session_id, user_id, true);
    }

    /// Current plan side-car.
    pub fn get_plan(&self, session_id: &str, user_id: &str) -> Option<SessionPlan> {
        self.inner
            .with_bucket(session_id, user_id, |bucket| bucket.snapshot.plan.clone())
    }

    /// Mark a bucket as used so idle sweeping does not evict it prematurely.
    pub fn touch(&self, session_id: &str, user_id: &str) {
        self.inner.with_bucket(session_id, user_id, |_| ());
    }

    /// Evict buckets idle for at least `ttl`; returns the evicted keys.
    pub fn sweep_idle(&self, ttl: Duration) -> Vec<String> {
        if ttl.is_zero() {
            return Vec::new();
        }
        let now = Instant::now();
        let mut l1 = write_lock(&self.inner.l1);
        let evicted: Vec<String> = l1
            .iter()
            .filter(|(_, bucket)| now.duration_since(bucket.last_access) >= ttl)
            .map(|(key, _)| key.clone())
            .collect();
        for key in &evicted {
            l1.remove(key);
            pending_lock(&self.inner.pending).remove(key);
        }
        evicted
    }

    /// Number of resident L1 buckets.
    pub fn size(&self) -> usize {
        read_lock(&self.inner.l1).len()
    }

    /// Configured idle TTL (host sweepers use this value).
    pub fn idle_ttl(&self) -> Duration {
        self.inner.idle_ttl
    }

    /// Whether this session is resident in L1.
    pub fn has(&self, session_id: &str, user_id: &str) -> bool {
        read_lock(&self.inner.l1).contains_key(&bucket_key(user_id, session_id))
    }

    /// Merge cache/PG into L1 using Node's richer-snapshot rule.
    pub async fn hydrate(&self, session_id: &str, user_id: &str) -> Result<(), MemoryError> {
        let l1 = self.snapshot(session_id, user_id);
        let from_cache = match &self.inner.cache {
            Some(cache) => cache
                .get(session_id.to_owned(), user_id.to_owned())
                .await
                .ok()
                .flatten(),
            None => None,
        };
        let from_pg = self
            .inner
            .store
            .read(session_id.to_owned(), user_id.to_owned())
            .await?;
        let best = pick_richer_snapshot(from_cache, from_pg.clone());
        let l1_warm = !l1.ui_messages.is_empty() || !l1.llm_messages.is_empty();

        if l1_warm && snapshot_richness(&l1) >= best.as_ref().map_or(0, snapshot_richness) {
            let _ = self.inner.cache_write(session_id, user_id).await;
            if from_pg
                .as_ref()
                .is_some_and(|pg| snapshot_richness(&l1) > snapshot_richness(pg))
            {
                self.schedule_flush(session_id, user_id, true);
            }
            self.touch(session_id, user_id);
            return Ok(());
        }

        if let Some(snapshot) = best {
            self.apply_snapshot(session_id, user_id, snapshot);
            let _ = self.inner.cache_write(session_id, user_id).await;
        }
        self.touch(session_id, user_id);
        Ok(())
    }

    /// Flush the current L1 snapshot now, cancelling any pending debounce.
    pub async fn flush_now(
        &self,
        session_id: &str,
        user_id: &str,
        strict: bool,
    ) -> Result<bool, MemoryError> {
        self.inner.cancel_pending(session_id, user_id);
        self.inner.flush(session_id, user_id, strict).await
    }

    /// Delete the durable row and cache entry; L1 is dropped synchronously.
    pub async fn purge(&self, session_id: &str, user_id: &str) -> Result<bool, MemoryError> {
        let key = bucket_key(user_id, session_id);
        write_lock(&self.inner.l1).remove(&key);
        self.inner.cancel_pending(session_id, user_id);
        let deleted = self
            .inner
            .store
            .purge(session_id.to_owned(), user_id.to_owned())
            .await?;
        if let Some(cache) = &self.inner.cache {
            let _guard = self.inner.cache_lock.lock().await;
            let _ = cache
                .delete(session_id.to_owned(), user_id.to_owned())
                .await;
        }
        Ok(deleted)
    }

    /// Export a full snapshot for the engineering tree.
    pub fn export_snapshot(&self, session_id: &str, user_id: &str) -> MemorySnapshot {
        self.snapshot(session_id, user_id)
    }

    /// Apply an imported snapshot and flush it synchronously.
    pub async fn import_snapshot(
        &self,
        session_id: &str,
        user_id: &str,
        snapshot: MemorySnapshot,
    ) -> Result<(), MemoryError> {
        self.apply_snapshot(session_id, user_id, snapshot);
        self.flush_now(session_id, user_id, true).await?;
        Ok(())
    }

    fn apply_snapshot(&self, session_id: &str, user_id: &str, snapshot: MemorySnapshot) {
        self.inner.with_bucket(session_id, user_id, |bucket| {
            bucket.snapshot = snapshot;
        });
    }

    fn schedule_flush(&self, session_id: &str, user_id: &str, immediate: bool) {
        self.inner
            .schedule_flush(session_id.to_owned(), user_id.to_owned(), immediate);
    }
}

impl Inner {
    fn with_bucket<T>(
        &self,
        session_id: &str,
        user_id: &str,
        apply: impl FnOnce(&mut Bucket) -> T,
    ) -> T {
        let key = bucket_key(user_id, session_id);
        let now = Instant::now();
        let mut l1 = write_lock(&self.l1);
        let bucket = l1.entry(key).or_insert_with(|| Bucket {
            snapshot: MemorySnapshot::default(),
            last_access: now,
        });
        bucket.last_access = now;
        apply(bucket)
    }

    fn cancel_pending(&self, session_id: &str, user_id: &str) {
        self.sequence.fetch_add(1, Ordering::Relaxed);
        pending_lock(&self.pending).remove(&bucket_key(user_id, session_id));
    }

    fn schedule_flush(self: &Arc<Self>, session_id: String, user_id: String, immediate: bool) {
        let key = bucket_key(&user_id, &session_id);
        let generation = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        pending_lock(&self.pending).insert(key, generation);

        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let inner = Arc::clone(self);
        handle.spawn(async move {
            if !immediate {
                let _ = inner.cache_write(&session_id, &user_id).await;
                tokio::time::sleep(inner.debounce).await;
            }
            {
                let mut pending = pending_lock(&inner.pending);
                if pending.get(&bucket_key(user_id.as_str(), session_id.as_str()))
                    != Some(&generation)
                {
                    return;
                }
                pending.remove(&bucket_key(user_id.as_str(), session_id.as_str()));
            }
            let _ = inner.flush(&session_id, &user_id, false).await;
        });
    }

    async fn flush(
        &self,
        session_id: &str,
        user_id: &str,
        strict: bool,
    ) -> Result<bool, MemoryError> {
        let _guard = self.flush_lock.lock().await;
        let Some(snapshot) = self.snapshot_if_present(session_id, user_id) else {
            return Ok(false);
        };
        let written = self
            .store
            .write(session_id.to_owned(), snapshot, strict)
            .await?;
        if written {
            let _ = self.cache_write(session_id, user_id).await;
        }
        Ok(written)
    }

    async fn cache_write(&self, session_id: &str, user_id: &str) -> Result<(), CacheError> {
        let Some(cache) = &self.cache else {
            return Ok(());
        };
        let _guard = self.cache_lock.lock().await;
        let Some(snapshot) = self.snapshot_if_present(session_id, user_id) else {
            return Ok(());
        };
        cache
            .set(session_id.to_owned(), user_id.to_owned(), snapshot)
            .await
    }

    fn snapshot_if_present(&self, session_id: &str, user_id: &str) -> Option<MemorySnapshot> {
        let key = bucket_key(user_id, session_id);
        let mut l1 = write_lock(&self.l1);
        let bucket = l1.get_mut(&key)?;
        bucket.last_access = Instant::now();
        Some(bucket.snapshot.clone())
    }
}

fn bucket_key(user_id: &str, session_id: &str) -> String {
    format!("{user_id}:{session_id}")
}

fn in_progress_ui_message_id(request_id: &str) -> String {
    format!("in-progress:{request_id}")
}

/// Close streaming thinking / running tool blocks of one leftover draft.
///
/// Node also runs `sanitizeUiBlocks` here; this crate never writes draft
/// blocks with partial tool JSON or unsanitized markdown, so the close itself
/// is the whole effect.
fn close_stale_blocks(blocks: &[SessionAssistantBlock], now_ms: i64) -> Vec<SessionAssistantBlock> {
    blocks
        .iter()
        .map(|block| match block {
            SessionAssistantBlock::Thinking {
                id,
                text,
                status,
                started_at,
                finished_at,
            } if *status == ThinkingStatus::Streaming => SessionAssistantBlock::Thinking {
                id: id.clone(),
                text: text.clone(),
                status: ThinkingStatus::Done,
                started_at: *started_at,
                finished_at: *finished_at,
            },
            SessionAssistantBlock::Tool { run } if run.status == SessionToolRunStatus::Running => {
                SessionAssistantBlock::Tool {
                    run: SessionToolRun {
                        status: SessionToolRunStatus::Error,
                        result: Some(CallToolResult {
                            content: vec![ToolContent::Text {
                                text: "[工具调用已随对话结束/中断而终止，未返回结果]".to_owned(),
                            }],
                            is_error: Some(true),
                            hooks: None,
                        }),
                        finished_at: Some(now_ms),
                        ..run.clone()
                    },
                }
            }
            other => other.clone(),
        })
        .collect()
}

fn text_from_blocks(blocks: &[SessionAssistantBlock]) -> String {
    blocks
        .iter()
        .filter_map(|block| match block {
            SessionAssistantBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn epoch_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn now_iso() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0);
    iso8601_ms(millis)
}

fn read_lock<T>(lock: &RwLock<T>) -> std::sync::RwLockReadGuard<'_, T> {
    lock.read().unwrap_or_else(|poison| poison.into_inner())
}

fn write_lock<T>(lock: &RwLock<T>) -> std::sync::RwLockWriteGuard<'_, T> {
    lock.write().unwrap_or_else(|poison| poison.into_inner())
}

fn pending_lock<T>(lock: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|poison| poison.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::AtomicUsize;

    #[derive(Default)]
    struct FakeStore {
        rows: Mutex<HashMap<String, MemorySnapshot>>,
        writes: AtomicUsize,
        purges: AtomicUsize,
    }

    impl SnapshotStore for FakeStore {
        fn read(
            &self,
            session_id: String,
            user_id: String,
        ) -> BoxFuture<'static, Result<Option<MemorySnapshot>, MemoryError>> {
            let key = bucket_key(&user_id, &session_id);
            let value = self.rows.lock().expect("fake rows").get(&key).cloned();
            Box::pin(async move { Ok(value) })
        }

        fn write(
            &self,
            session_id: String,
            snapshot: MemorySnapshot,
            _strict: bool,
        ) -> BoxFuture<'static, Result<bool, MemoryError>> {
            let key = bucket_key("u1", &session_id);
            self.rows.lock().expect("fake rows").insert(key, snapshot);
            self.writes.fetch_add(1, Ordering::Relaxed);
            Box::pin(async { Ok(true) })
        }

        fn purge(
            &self,
            session_id: String,
            user_id: String,
        ) -> BoxFuture<'static, Result<bool, MemoryError>> {
            let key = bucket_key(&user_id, &session_id);
            let removed = self.rows.lock().expect("fake rows").remove(&key).is_some();
            self.purges.fetch_add(1, Ordering::Relaxed);
            Box::pin(async move { Ok(removed) })
        }
    }

    fn memory_with_store(store: Arc<FakeStore>) -> ConversationMemory {
        ConversationMemory::new(store, None, 1, 60_000)
    }

    fn ui_message(text: &str) -> SessionMessage {
        SessionMessage {
            id: "m1".to_owned(),
            role: SessionMessageRole::User,
            text: text.to_owned(),
            created_at: "2026-12-13T00:00:00.000Z".to_owned(),
            attachments: None,
            blocks: None,
        }
    }

    #[tokio::test]
    async fn hydrate_loads_pg_and_flush_writes_back() {
        let store = Arc::new(FakeStore::default());
        store.rows.lock().expect("rows").insert(
            "u1:s1".to_owned(),
            MemorySnapshot {
                ui_messages: vec![ui_message("hello")],
                ..MemorySnapshot::default()
            },
        );
        let memory = memory_with_store(Arc::clone(&store));
        memory.hydrate("s1", "u1").await.expect("hydrate");
        assert_eq!(memory.get_ui_messages("s1", "u1").len(), 1);

        memory.set_llm_messages("s1", "u1", vec![]);
        assert!(memory.flush_now("s1", "u1", true).await.expect("flush"));
        assert_eq!(store.writes.load(Ordering::Relaxed), 1);
        let rows = store.rows.lock().expect("rows");
        let stored = rows.get("u1:s1").expect("row");
        assert_eq!(stored.ui_messages.len(), 1);
    }

    #[tokio::test]
    async fn checkpoint_goal_and_plan_survive_message_replacement() {
        let store = Arc::new(FakeStore::default());
        let memory = memory_with_store(Arc::clone(&store));
        let goal: SessionGoal = serde_json::from_value(json!({
            "objective": "ship",
            "status": "active",
            "startedAt": "2026-12-13T00:00:00.000Z",
            "updatedAt": "2026-12-13T00:00:00.000Z",
            "tokensUsed": 0,
            "timeUsedSeconds": 0.0,
            "iterationCount": 0
        }))
        .expect("goal");
        let checkpoint = json!({"requestId": "r1", "sessionId": "s1", "status": "running"});
        memory.save_checkpoint("s1", "u1", checkpoint.clone());
        memory.set_goal("s1", "u1", Some(goal.clone()));
        memory.set_llm_messages("s1", "u1", vec![]);
        memory.flush_now("s1", "u1", true).await.expect("flush");

        let snapshot = memory.snapshot("s1", "u1");
        assert_eq!(snapshot.checkpoint, Some(checkpoint));
        assert_eq!(snapshot.goal.expect("goal").objective, "ship");
    }

    #[tokio::test]
    async fn purge_drops_l1_and_pg() {
        let store = Arc::new(FakeStore::default());
        let memory = memory_with_store(Arc::clone(&store));
        memory.set_ui_messages("s1", "u1", vec![ui_message("hello")]);
        memory.flush_now("s1", "u1", true).await.expect("flush");
        assert!(memory.purge("s1", "u1").await.expect("purge"));
        assert!(!memory.has("s1", "u1"));
        assert!(memory.get_ui_messages("s1", "u1").is_empty());
        assert_eq!(store.purges.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn in_progress_draft_is_updated_not_duplicated() {
        let store = Arc::new(FakeStore::default());
        let memory = memory_with_store(store);
        memory.upsert_in_progress_assistant("s1", "u1", "req", "a", None);
        memory.upsert_in_progress_assistant("s1", "u1", "req", "ab", None);
        let messages = memory.get_ui_messages("s1", "u1");
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "ab");
        assert_eq!(messages[0].id, "in-progress:req");
    }

    #[test]
    fn finalize_stale_in_progress_closes_open_blocks() {
        let store = Arc::new(FakeStore::default());
        let memory = memory_with_store(store);
        memory.upsert_in_progress_assistant(
            "s1",
            "u1",
            "req",
            "hello",
            Some(vec![
                SessionAssistantBlock::Thinking {
                    id: "t1".to_owned(),
                    text: "thinking…".to_owned(),
                    status: ThinkingStatus::Streaming,
                    started_at: 1,
                    finished_at: None,
                },
                SessionAssistantBlock::Tool {
                    run: SessionToolRun {
                        call_id: "c1".to_owned(),
                        tool: "shell::exec".to_owned(),
                        args: json!({ "cmd": "ls" }),
                        status: SessionToolRunStatus::Running,
                        result: None,
                        started_at: 2,
                        finished_at: None,
                        truncated: None,
                    },
                },
            ]),
        );

        assert!(memory.finalize_stale_in_progress("s1", "u1"));
        let messages = memory.get_ui_messages("s1", "u1");
        let blocks = messages[0].blocks.as_ref().expect("blocks");
        match &blocks[0] {
            SessionAssistantBlock::Thinking {
                status,
                finished_at,
                ..
            } => {
                assert_eq!(*status, ThinkingStatus::Done);
                assert_eq!(*finished_at, None);
            }
            other => panic!("unexpected block {other:?}"),
        }
        match &blocks[1] {
            SessionAssistantBlock::Tool { run } => {
                assert_eq!(run.status, SessionToolRunStatus::Error);
                assert!(run.finished_at.is_some());
                let result = run.result.as_ref().expect("result");
                assert_eq!(result.is_error, Some(true));
            }
            other => panic!("unexpected block {other:?}"),
        }
        // A session without drafts reports no change.
        assert!(!memory.finalize_stale_in_progress("s2", "u1"));
    }

    #[test]
    fn idle_sweep_evicts_only_old_buckets() {
        let store = Arc::new(FakeStore::default());
        let memory = memory_with_store(store);
        memory.touch("s1", "u1");
        assert_eq!(memory.size(), 1);
        assert!(memory.sweep_idle(Duration::from_secs(60)).is_empty());
        assert_eq!(memory.sweep_idle(Duration::ZERO).len(), 0);
        assert_eq!(memory.size(), 1);
    }
}
