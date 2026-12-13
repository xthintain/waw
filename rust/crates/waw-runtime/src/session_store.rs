//! `SessionStore` adapter backed by `waw_db::memory`.

use serde_json::{Map, Value};
use waw_agent::{iso8601_ms, BoxFuture, CheckpointStatus, RunCheckpoint, SessionStore, StoreError};
use waw_db::{MemorySnapshot, SessionMemoryService};

/// Durable session store for the agent core.
///
/// `save_messages` and `save_checkpoint` each read the existing snapshot first
/// so the three independent columns never clobber one another: replacing the
/// LLM messages preserves UI messages, checkpoint, goal, and plan; replacing
/// the checkpoint preserves everything else.
#[derive(Clone)]
pub struct DbSessionStore {
    memory: SessionMemoryService,
}

impl DbSessionStore {
    /// Build around a `waw` schema [`waw_db::Db`](waw_db::Db).
    pub fn new(memory: SessionMemoryService) -> Self {
        Self { memory }
    }

    async fn read_or_empty(
        &self,
        user_id: &str,
        session_id: &str,
    ) -> Result<MemorySnapshot, StoreError> {
        self.memory
            .read(session_id, user_id)
            .await
            .map(|snapshot| snapshot.unwrap_or_default())
            .map_err(store_error)
    }

    async fn persist(&self, session_id: &str, snapshot: &MemorySnapshot) -> Result<(), StoreError> {
        self.memory
            .write(session_id, snapshot, false)
            .await
            .map(|_| ())
            .map_err(store_error)
    }
}

impl SessionStore for DbSessionStore {
    fn save_messages(
        &self,
        user_id: String,
        session_id: String,
        messages: Vec<waw_contracts::LlmMessage>,
    ) -> BoxFuture<'static, Result<(), StoreError>> {
        let store = self.clone();
        Box::pin(async move {
            let mut snapshot = store.read_or_empty(&user_id, &session_id).await?;
            snapshot.llm_messages = messages;
            store.persist(&session_id, &snapshot).await
        })
    }

    fn save_checkpoint(
        &self,
        checkpoint: RunCheckpoint,
    ) -> BoxFuture<'static, Result<(), StoreError>> {
        let store = self.clone();
        Box::pin(async move {
            let user_id = checkpoint.user_id.clone();
            let session_id = checkpoint.session_id.clone();
            let encoded = checkpoint_to_json(&checkpoint).map_err(|error| {
                StoreError::new(format!("serialize run checkpoint failed: {error}"))
            })?;
            let mut snapshot = store.read_or_empty(&user_id, &session_id).await?;
            snapshot.checkpoint = Some(encoded);
            store.persist(&session_id, &snapshot).await
        })
    }
}

fn store_error(error: waw_db::MemoryError) -> StoreError {
    StoreError::new(error.to_string())
}

/// Encode a core checkpoint as the JSON object Node writes into the
/// `checkpoint` column. Optional HITL is omitted when absent, matching
/// `JSON.stringify` of an object with an undefined optional field.
pub fn checkpoint_to_json(checkpoint: &RunCheckpoint) -> Result<Value, serde_json::Error> {
    let mut object = Map::new();
    object.insert(
        "requestId".to_owned(),
        Value::String(checkpoint.request_id.clone()),
    );
    object.insert(
        "sessionId".to_owned(),
        Value::String(checkpoint.session_id.clone()),
    );
    object.insert(
        "userId".to_owned(),
        Value::String(checkpoint.user_id.clone()),
    );
    object.insert(
        "status".to_owned(),
        Value::String(checkpoint_status(checkpoint.status).to_owned()),
    );
    object.insert(
        "messages".to_owned(),
        serde_json::to_value(&checkpoint.messages)?,
    );
    if let Some(pending) = &checkpoint.pending_hitl {
        object.insert("pendingHitl".to_owned(), serde_json::to_value(pending)?);
    }
    object.insert(
        "updatedAt".to_owned(),
        Value::String(checkpoint.updated_at.clone()),
    );
    // Keep timestamps provably RFC-3339 in case a caller supplies an empty
    // string (the core normally supplies iso8601_ms).
    if checkpoint.updated_at.is_empty() {
        object.insert("updatedAt".to_owned(), Value::String(iso8601_ms(0)));
    }
    Ok(Value::Object(object))
}

fn checkpoint_status(status: CheckpointStatus) -> &'static str {
    match status {
        CheckpointStatus::Running => "running",
        CheckpointStatus::AwaitingHitl => "awaiting_hitl",
        CheckpointStatus::Interrupted => "interrupted",
        CheckpointStatus::Failed => "failed",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn checkpoint(status: CheckpointStatus) -> RunCheckpoint {
        RunCheckpoint {
            request_id: "req-1".to_owned(),
            session_id: "s1".to_owned(),
            user_id: "u1".to_owned(),
            status,
            messages: vec![],
            pending_hitl: None,
            updated_at: "2026-12-13T00:00:00.000Z".to_owned(),
        }
    }

    #[test]
    fn checkpoint_json_uses_node_field_names() {
        let value = checkpoint_to_json(&checkpoint(CheckpointStatus::Interrupted)).expect("json");
        assert_eq!(value["requestId"], "req-1");
        assert_eq!(value["sessionId"], "s1");
        assert_eq!(value["userId"], "u1");
        assert_eq!(value["status"], "interrupted");
        assert_eq!(value["messages"], serde_json::json!([]));
        assert_eq!(value["updatedAt"], "2026-12-13T00:00:00.000Z");
        assert!(value.get("pendingHitl").is_none());
    }

    #[test]
    fn all_checkpoint_statuses_map_to_the_wire_values() {
        for (status, expected) in [
            (CheckpointStatus::Running, "running"),
            (CheckpointStatus::AwaitingHitl, "awaiting_hitl"),
            (CheckpointStatus::Interrupted, "interrupted"),
            (CheckpointStatus::Failed, "failed"),
        ] {
            assert_eq!(checkpoint_status(status), expected);
        }
    }
}
