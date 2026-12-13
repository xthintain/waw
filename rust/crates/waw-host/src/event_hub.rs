//! The host's SSE fan-out: sequence numbers, replay, and delta coalescing.
//!
//! Mirrors `tui/src/host/event-hub.ts`. The transport is one-way (SSE), so the
//! hub earns reconnect safety with a cursor instead of a duplex rebind:
//!
//! - **Sequence + replay.** Every published frame gets a monotonically
//!   increasing `seq`, stays in a bounded ring, and can be replayed from
//!   `GET /events?after=<seq>` (or `Last-Event-ID`). A cursor older than the
//!   ring reports a gap instead of pretending the replay is complete.
//! - **Carry.** Consecutive `block` deltas (`text`, or `thinking` without `ms`)
//!   belonging to one run are merged for ~50 ms before hitting the wire. Any
//!   other event flushes its run first, and a global event flushes every
//!   pending run, so a tool card can never overtake the text before it.
//!
//! Replay and live subscription happen under one lock: a subscriber receives
//! [`EventHub::subscribe`]'s replay snapshot and then the broadcast stream,
//! with no window in which a frame can be lost or delivered twice.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde_json::{Map, Value};
use tokio::sync::broadcast;

/// Default merge window for consecutive deltas.
pub const TOKEN_COALESCE_MS: u64 = 50;
/// Default number of frames retained for replay.
pub const DEFAULT_CAPACITY: usize = 2048;

/// One buffered frame in publish order. `seq` is 1-based and never reused.
#[derive(Debug, Clone, PartialEq)]
pub struct HostFrame {
    pub seq: u64,
    pub event: Value,
}

/// What a live SSE subscriber receives.
///
/// `Ephemeral` frames (pings) are written to connected clients but are neither
/// sequenced nor retained — exactly Node's `broadcastPing`.
#[derive(Debug, Clone, PartialEq)]
pub enum LiveFrame {
    Buffered(HostFrame),
    Ephemeral(Value),
}

/// An atomic bootstrap snapshot plus the live stream that follows it.
///
/// Node reads the cursor, birth cursor, gap flag, replay, and subscription in
/// one synchronous turn. Taking them under one lock keeps `/events` from
/// reporting a cursor older than the frames it replays.
pub struct HubSnapshot {
    /// Newest sequence number at snapshot time (the reconnect cursor).
    pub latest: u64,
    /// Oldest frame still in the ring, or `latest + 1` when empty.
    pub oldest: u64,
    /// Whether `after` predates the ring, so the replay is incomplete.
    pub gap: bool,
    pub replay: Vec<HostFrame>,
    pub receiver: broadcast::Receiver<LiveFrame>,
}

/// Replay ring size and coalescing window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventHubOptions {
    pub capacity: usize,
    pub coalesce: Duration,
}

impl Default for EventHubOptions {
    fn default() -> Self {
        Self {
            capacity: DEFAULT_CAPACITY,
            coalesce: Duration::from_millis(TOKEN_COALESCE_MS),
        }
    }
}

struct Pending {
    /// The latest delta of the run (identity fields, attachments, …).
    event: Value,
    /// Merged text from every delta since the last flush.
    text: String,
    /// `"text"` or `"thinking"`.
    kind: &'static str,
    /// Guards against a timer that fires after the run was flushed another way.
    token: u64,
}

struct HubState {
    ring: VecDeque<HostFrame>,
    seq: u64,
    carry: HashMap<String, Pending>,
    next_token: u64,
    capacity: usize,
    sender: broadcast::Sender<LiveFrame>,
}

/// Cloneable handle to the shared hub.
#[derive(Clone)]
pub struct EventHub {
    inner: Arc<Mutex<HubState>>,
    coalesce: Duration,
}

impl Default for EventHub {
    fn default() -> Self {
        Self::new()
    }
}

impl EventHub {
    pub fn new() -> Self {
        Self::with_options(EventHubOptions::default())
    }

    pub fn with_options(options: EventHubOptions) -> Self {
        // A broadcast channel cannot have capacity 0; the ring may still be
        // empty (an explicitly disabled replay buffer).
        let (sender, _receiver) = broadcast::channel(options.capacity.max(1));
        Self {
            inner: Arc::new(Mutex::new(HubState {
                ring: VecDeque::new(),
                seq: 0,
                carry: HashMap::new(),
                next_token: 0,
                capacity: options.capacity,
                sender,
            })),
            coalesce: options.coalesce,
        }
    }

    fn state(&self) -> MutexGuard<'_, HubState> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The newest sequence number handed out (0 before the first event).
    pub fn latest_seq(&self) -> u64 {
        self.state().seq
    }

    /// The oldest replayable sequence number, or `latest_seq + 1` when empty.
    pub fn oldest_seq(&self) -> u64 {
        oldest_locked(&self.state())
    }

    /// Publish an event, coalescing bare deltas and flushing before any other
    /// event so transcript order is preserved.
    pub fn publish(&self, event: Value) {
        let Some((kind, text)) = delta_of(&event) else {
            let key = owner_key(&event);
            let mut state = self.state();
            match key {
                Some(key) => {
                    flush_key(&mut state, &key);
                }
                None => flush_all_locked(&mut state),
            }
            append_locked(&mut state, event);
            return;
        };

        let Some(key) = owner_key(&event) else {
            // A run-less delta cannot be attributed to a carry slot; send it.
            let mut state = self.state();
            append_locked(&mut state, event);
            return;
        };
        let text = text.to_owned();

        let schedule = {
            let mut state = self.state();
            match state.carry.get_mut(&key) {
                Some(pending) => {
                    pending.event = event;
                    pending.text.push_str(&text);
                    None
                }
                None => {
                    let token = state.next_token;
                    state.next_token = state.next_token.saturating_add(1);
                    state.carry.insert(
                        key.clone(),
                        Pending {
                            event,
                            text,
                            kind,
                            token,
                        },
                    );
                    Some(token)
                }
            }
        };
        if let Some(token) = schedule {
            self.schedule_flush(key, token);
        }
    }

    /// Append without coalescing (bootstrap and test hooks).
    pub fn append(&self, event: Value) -> HostFrame {
        let mut state = self.state();
        append_locked(&mut state, event)
    }

    /// Frames the client has not seen yet. `after = 0` means everything.
    pub fn replay(&self, after: u64) -> Vec<HostFrame> {
        let state = self.state();
        replay_locked(&state, after)
    }

    /// Replay what `after` missed, then follow live, atomically.
    pub fn subscribe(&self, after: u64) -> (Vec<HostFrame>, broadcast::Receiver<LiveFrame>) {
        let snapshot = self.snapshot(after);
        (snapshot.replay, snapshot.receiver)
    }

    /// Cursor, ring bounds, gap flag, replay, and live receiver under one lock.
    pub fn snapshot(&self, after: u64) -> HubSnapshot {
        let state = self.state();
        // Subscribe BEFORE snapshotting: a publish either happens before the
        // lock (and is in the snapshot) or after it (and reaches the receiver).
        let receiver = state.sender.subscribe();
        HubSnapshot {
            latest: state.seq,
            oldest: oldest_locked(&state),
            gap: gap_locked(&state, after),
            replay: replay_locked(&state, after),
            receiver,
        }
    }

    /// True when `after` predates the ring, so a replay cannot be complete.
    pub fn has_gap(&self, after: u64) -> bool {
        gap_locked(&self.state(), after)
    }

    /// Emit every pending delta now.
    pub fn flush_all(&self) {
        let mut state = self.state();
        flush_all_locked(&mut state);
    }

    /// Drop pending text without emitting it (stream teardown).
    pub fn discard(&self) {
        self.state().carry.clear();
    }

    /// Write a frame to connected clients without sequencing or buffering.
    pub fn broadcast_ephemeral(&self, event: Value) {
        let _ = self.state().sender.send(LiveFrame::Ephemeral(event));
    }

    /// How many live receivers the hub currently has.
    pub fn subscriber_count(&self) -> usize {
        self.state().sender.receiver_count()
    }

    fn schedule_flush(&self, key: String, token: u64) {
        let delay = self.coalesce;
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => {
                let hub = self.clone();
                handle.spawn(async move {
                    tokio::time::sleep(delay).await;
                    hub.flush_token(&key, token);
                });
            }
            Err(_) => {
                // No reactor (a synchronous embedder): flush now rather than
                // dropping the delta on the floor.
                self.flush_token(&key, token);
            }
        }
    }

    fn flush_token(&self, key: &str, token: u64) {
        let mut state = self.state();
        if state.carry.get(key).map(|pending| pending.token) != Some(token) {
            return;
        }
        flush_key(&mut state, key);
    }
}

fn replay_locked(state: &HubState, after: u64) -> Vec<HostFrame> {
    state
        .ring
        .iter()
        .filter(|frame| frame.seq > after)
        .cloned()
        .collect()
}

fn oldest_locked(state: &HubState) -> u64 {
    state
        .ring
        .front()
        .map(|frame| frame.seq)
        .unwrap_or_else(|| state.seq.saturating_add(1))
}

/// A replay from `after` is complete iff the first missing frame (`after + 1`)
/// is still in the ring. `after = 0` is a first connection, not a gap.
fn gap_locked(state: &HubState, after: u64) -> bool {
    after > 0 && after < oldest_locked(state).saturating_sub(1)
}

fn append_locked(state: &mut HubState, event: Value) -> HostFrame {
    state.seq = state.seq.saturating_add(1);
    let frame = HostFrame {
        seq: state.seq,
        event,
    };
    state.ring.push_back(frame.clone());
    while state.ring.len() > state.capacity {
        state.ring.pop_front();
    }
    let _ = state.sender.send(LiveFrame::Buffered(frame.clone()));
    frame
}

fn flush_key(state: &mut HubState, key: &str) -> Option<HostFrame> {
    let pending = state.carry.remove(key)?;
    let mut event = pending.event;
    if let Value::Object(ref mut map) = event {
        let mut block = Map::new();
        block.insert("kind".to_owned(), Value::String(pending.kind.to_owned()));
        block.insert("text".to_owned(), Value::String(pending.text));
        map.insert("block".to_owned(), Value::Object(block));
    }
    Some(append_locked(state, event))
}

fn flush_all_locked(state: &mut HubState) {
    let keys: Vec<String> = state.carry.keys().cloned().collect();
    for key in keys {
        flush_key(state, &key);
    }
}

/// The coalescable part of an event, if it has one.
///
/// Only bare deltas qualify. A `thinking` block carrying `ms` is a settled
/// segment; merging it with the next delta would erase the boundary the UI
/// draws, so it flushes instead.
fn delta_of(event: &Value) -> Option<(&'static str, &str)> {
    if event.get("type").and_then(Value::as_str) != Some("block") {
        return None;
    }
    let block = event.get("block")?;
    let text = block.get("text").and_then(Value::as_str)?;
    if text.is_empty() {
        return None;
    }
    match block.get("kind").and_then(Value::as_str)? {
        "text" => Some(("text", text)),
        // Any `ms` key (including an explicit null) marks a settled segment:
        // TS compares against `undefined`, and JSON null is defined.
        "thinking" if block.get("ms").is_none() => Some(("thinking", text)),
        _ => None,
    }
}

fn owner_key(event: &Value) -> Option<String> {
    let session = event
        .get("sessionId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let request = event
        .get("requestId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if session.is_empty() && request.is_empty() {
        None
    } else {
        Some(format!("{session}|{request}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn text(session: &str, request: &str, value: &str) -> Value {
        json!({
            "type": "block",
            "block": { "kind": "text", "text": value },
            "sessionId": session,
            "requestId": request,
        })
    }

    #[test]
    fn numbers_frames_and_replays_only_what_a_cursor_missed() {
        let hub = EventHub::new();
        hub.publish(json!({"type": "state", "state": "run"}));
        hub.publish(json!({"type": "state", "state": "idle"}));
        assert_eq!(hub.latest_seq(), 2);

        assert_eq!(
            hub.replay(0)
                .into_iter()
                .map(|frame| frame.seq)
                .collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(
            hub.replay(1)
                .into_iter()
                .map(|frame| frame.seq)
                .collect::<Vec<_>>(),
            vec![2]
        );
        assert!(hub.replay(2).is_empty());
    }

    #[test]
    fn subscribe_replays_then_follows_live() {
        let hub = EventHub::new();
        hub.publish(json!({"type": "session_updated", "title": "before"}));
        let (replay, mut live) = hub.subscribe(0);
        assert_eq!(replay.len(), 1);

        hub.publish(json!({"type": "session_updated", "title": "after"}));
        let frame = live.try_recv().expect("live frame");
        assert_eq!(
            frame,
            LiveFrame::Buffered(HostFrame {
                seq: 2,
                event: json!({"type": "session_updated", "title": "after"}),
            })
        );
        assert_eq!(hub.subscriber_count(), 1);
    }

    #[test]
    fn reports_a_gap_when_the_cursor_predates_the_ring() {
        let hub = EventHub::with_options(EventHubOptions {
            capacity: 2,
            coalesce: Duration::from_millis(50),
        });
        for index in 0..5 {
            hub.publish(json!({"type": "session_updated", "title": format!("t{index}")}));
        }
        assert_eq!(hub.latest_seq(), 5);
        assert_eq!(hub.oldest_seq(), 4);
        assert!(hub.has_gap(1));
        assert!(!hub.has_gap(3));
        // A first connection wants whatever is buffered, not a gap.
        assert!(!hub.has_gap(0));
        assert_eq!(hub.replay(0).len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn merges_consecutive_deltas_of_one_run() {
        let hub = EventHub::new();
        hub.publish(text("s", "r1", "Hel"));
        hub.publish(text("s", "r1", "lo"));
        assert_eq!(hub.latest_seq(), 0, "nothing on the wire yet");

        // Let the spawned flush tasks poll once so their sleeps are registered
        // before the clock advances past the window.
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }
        tokio::time::advance(Duration::from_millis(TOKEN_COALESCE_MS)).await;
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }

        let frames = hub.replay(0);
        assert_eq!(frames.len(), 1);
        assert_eq!(
            frames[0].event,
            json!({
                "type": "block",
                "block": { "kind": "text", "text": "Hello" },
                "sessionId": "s",
                "requestId": "r1",
            })
        );
    }

    #[tokio::test(start_paused = true)]
    async fn keeps_two_runs_apart_while_they_stream() {
        let hub = EventHub::new();
        hub.publish(text("a", "ra", "A1"));
        hub.publish(text("b", "rb", "B1"));
        hub.publish(text("a", "ra", "A2"));
        hub.flush_all();

        let texts: Vec<String> = hub
            .replay(0)
            .into_iter()
            .filter_map(|frame| {
                frame
                    .event
                    .get("block")
                    .and_then(|block| block.get("text"))
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
            .collect();
        let mut sorted = texts.clone();
        sorted.sort();
        assert_eq!(sorted, vec!["A1A2".to_owned(), "B1".to_owned()]);
    }

    #[tokio::test(start_paused = true)]
    async fn flushes_pending_text_before_a_later_event() {
        let hub = EventHub::new();
        hub.publish(text("s", "r1", "written"));
        hub.publish(json!({
            "type": "block",
            "block": { "kind": "tool", "name": "shell::exec", "status": "run" },
            "sessionId": "s",
            "requestId": "r1",
        }));

        let frames = hub.replay(0);
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].event["block"]["text"], json!("written"));
        assert_eq!(frames[1].event["block"]["kind"], json!("tool"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_settled_thinking_segment_is_not_merged_into_the_next_delta() {
        let hub = EventHub::new();
        hub.publish(json!({
            "type": "block",
            "block": { "kind": "thinking", "text": "pondering", "ms": 1200 },
            "sessionId": "s",
            "requestId": "r1",
        }));
        hub.publish(text("s", "r1", "answer"));
        // The settled block went straight out; only the text waits.
        let frames = hub.replay(0);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].event["block"]["ms"], json!(1200));

        hub.flush_all();
        assert_eq!(hub.replay(0).len(), 2);
    }

    #[tokio::test(start_paused = true)]
    async fn a_global_event_flushes_every_pending_run() {
        let hub = EventHub::new();
        hub.publish(text("a", "ra", "A"));
        hub.publish(text("b", "rb", "B"));
        hub.publish(json!({"type": "metrics", "metrics": {"reasoning": "high"}}));

        let kinds: Vec<String> = hub
            .replay(0)
            .into_iter()
            .map(|frame| {
                frame
                    .event
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned()
            })
            .collect();
        assert_eq!(kinds, vec!["block", "block", "metrics"]);
    }

    #[tokio::test(start_paused = true)]
    async fn discard_drops_pending_text() {
        let hub = EventHub::new();
        hub.publish(text("s", "r1", "lost"));
        hub.discard();
        tokio::time::advance(Duration::from_millis(TOKEN_COALESCE_MS)).await;
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }
        assert!(hub.replay(0).is_empty());
        assert_eq!(hub.latest_seq(), 0);
    }

    #[tokio::test]
    async fn ephemeral_frames_reach_live_clients_but_are_not_buffered() {
        let hub = EventHub::new();
        let (replay, mut live) = hub.subscribe(0);
        assert!(replay.is_empty());

        hub.broadcast_ephemeral(json!({"type": "host", "state": "ready"}));
        assert_eq!(
            live.recv().await.expect("live ping"),
            LiveFrame::Ephemeral(json!({"type": "host", "state": "ready"}))
        );
        assert_eq!(hub.latest_seq(), 0);
        assert!(hub.replay(0).is_empty());
    }
}
