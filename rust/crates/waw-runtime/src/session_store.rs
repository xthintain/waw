//! `SessionStore` adapter backed by `waw_db::memory` through the cached memory
//! facade.

use serde_json::{Map, Value};
use waw_agent::{iso8601_ms, BoxFuture, CheckpointStatus, RunCheckpoint, SessionStore, StoreError};
use waw_contracts::llm::{LlmMessage, LlmUserContent};
use waw_contracts::session::SessionMessageRole;
use waw_db::SessionMemoryService;

use crate::memory::ConversationMemory;

/// Durable session store for the agent core.
///
/// `save_messages` updates L1 and relies on the 300 ms debounce; a following
/// `save_checkpoint` flushes immediately and therefore also persists the
/// messages already in L1. Replacing one column never clobbers the others
/// because [`ConversationMemory`] always rewrites the full snapshot.
#[derive(Clone)]
pub struct DbSessionStore {
    memory: ConversationMemory,
}

impl DbSessionStore {
    /// Build around the PG repository with Node's default L1/debounce settings.
    pub fn new(service: SessionMemoryService) -> Self {
        Self {
            memory: ConversationMemory::from_service(service),
        }
    }

    /// Build with an already-composed memory facade (e.g. Redis L2 enabled).
    pub fn with_memory(memory: ConversationMemory) -> Self {
        Self { memory }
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
            let previous = store.memory.get_llm_messages(&session_id, &user_id);
            let appended = messages
                .iter()
                .skip(previous.len())
                .cloned()
                .collect::<Vec<_>>();
            store
                .memory
                .set_llm_messages(&session_id, &user_id, messages);
            for message in appended {
                match message {
                    LlmMessage::User { content } => {
                        store.memory.append_ui_message(
                            &session_id,
                            &user_id,
                            SessionMessageRole::User,
                            user_text(content),
                            None,
                            None,
                        );
                    }
                    LlmMessage::Assistant { content, .. } => {
                        if let Some(text) = content.filter(|text| !text.is_empty()) {
                            store.memory.append_ui_message(
                                &session_id,
                                &user_id,
                                SessionMessageRole::Assistant,
                                text,
                                None,
                                None,
                            );
                        }
                    }
                    LlmMessage::Tool { .. } => {}
                }
            }
            Ok(())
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
            store.memory.save_checkpoint(&session_id, &user_id, encoded);
            store
                .memory
                .flush_now(&session_id, &user_id, false)
                .await
                .map(|_| ())
                .map_err(|error| StoreError::new(error.to_string()))
        })
    }
}

fn user_text(content: LlmUserContent) -> String {
    match content {
        LlmUserContent::Text(text) => text,
        LlmUserContent::Parts(parts) => parts
            .into_iter()
            .filter_map(|part| match part {
                waw_contracts::llm::LlmUserContentPart::Text { text } => Some(text),
                waw_contracts::llm::LlmUserContentPart::ImageUrl { .. } => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    }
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
    if let Some(partial) = &checkpoint.partial_assistant_text {
        object.insert(
            "partialAssistantText".to_owned(),
            Value::String(partial.clone()),
        );
    }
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
            partial_assistant_text: None,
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
    fn interrupted_checkpoint_keeps_the_partial_assistant_text() {
        let mut cp = checkpoint(CheckpointStatus::Interrupted);
        cp.partial_assistant_text = Some("half-streamed".to_owned());
        let value = checkpoint_to_json(&cp).expect("json");
        assert_eq!(value["partialAssistantText"], "half-streamed");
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
