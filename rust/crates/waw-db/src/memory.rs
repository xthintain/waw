//! Conversation-memory snapshot codec and PG read/write.
//!
//! Node persists the session memory as three JSON columns in
//! `waw.waw_session_memory`:
//!
//! - `llmMessages` — the model-facing conversation;
//! - `uiMessages` — the rebuildable chat transcript;
//! - `checkpoint` — the run checkpoint, optionally carrying goal/plan
//!   side-cars under `_wawGoalStore` / `_wawPlanStore` (there is no separate
//!   table, and Batch 1 must not add DDL).
//!
//! This module freezes that envelope and provides the PG leg only. The L1
//! process cache, 300 ms flush timer, Redis L2, and idle sweep are host
//! concerns; they are intentionally not duplicated here. A host can use
//! [`SessionMemoryService::read`] / [`SessionMemoryService::write`] as the
//! durable store behind those layers.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use thiserror::Error;
use waw_contracts::{LlmMessage, SessionGoal, SessionMessage, SessionPlan};

use crate::db::Db;
use crate::error::DbError;
use crate::repos::{SessionMemoryRepository, SessionMemoryUpsert, SessionRepository};

/// JSON key Node uses for the goal side-car in the checkpoint column.
pub const GOAL_STORE_KEY: &str = "_wawGoalStore";
/// JSON key Node uses for the plan side-car in the checkpoint column.
pub const PLAN_STORE_KEY: &str = "_wawPlanStore";

/// One durable conversation snapshot.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySnapshot {
    pub llm_messages: Vec<LlmMessage>,
    pub ui_messages: Vec<SessionMessage>,
    /// Raw run checkpoint JSON; its shape is owned by the agent core.
    /// Serialized as `null` when absent, matching Node's `snapshot()`.
    pub checkpoint: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal: Option<SessionGoal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<SessionPlan>,
}

/// The three values extracted from the checkpoint column.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DecodedCheckpoint {
    pub checkpoint: Option<Value>,
    pub goal: Option<SessionGoal>,
    pub plan: Option<SessionPlan>,
}

/// Errors from the typed memory layer.
#[derive(Debug, Error)]
pub enum MemoryError {
    #[error(transparent)]
    Db(#[from] DbError),
    #[error("session memory JSON is invalid: {0}")]
    Json(#[from] serde_json::Error),
    #[error("session {0} not found during strict memory write")]
    SessionNotFound(String),
}

/// Encode a checkpoint plus goal/plan side-cars exactly like Node's
/// `encodeCheckpointForPg`.
pub fn encode_checkpoint_for_pg(
    checkpoint: Option<&Value>,
    goal: Option<&SessionGoal>,
    plan: Option<&SessionPlan>,
) -> Result<Option<Value>, serde_json::Error> {
    let mut object = match checkpoint {
        Some(Value::Object(map)) => map.clone(),
        Some(other) => {
            let mut map = Map::new();
            map.insert("value".to_owned(), other.clone());
            map
        }
        None => Map::new(),
    };
    if let Some(goal) = goal {
        object.insert(GOAL_STORE_KEY.to_owned(), serde_json::to_value(goal)?);
    }
    if let Some(plan) = plan {
        object.insert(PLAN_STORE_KEY.to_owned(), serde_json::to_value(plan)?);
    }
    if object.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Object(object)))
    }
}

/// Decode the checkpoint column exactly like Node's
/// `decodeCheckpointFromPg`.
pub fn decode_checkpoint_from_pg(
    raw: Option<&Value>,
) -> Result<DecodedCheckpoint, serde_json::Error> {
    let Some(raw) = raw else {
        return Ok(DecodedCheckpoint::default());
    };
    let Some(object) = raw.as_object() else {
        return Ok(DecodedCheckpoint {
            checkpoint: Some(raw.clone()),
            goal: None,
            plan: None,
        });
    };

    let goal = object
        .get(GOAL_STORE_KEY)
        .filter(|value| !value.is_null())
        .map(|value| serde_json::from_value(value.clone()))
        .transpose()?;
    let plan = object
        .get(PLAN_STORE_KEY)
        .filter(|value| !value.is_null())
        .map(|value| serde_json::from_value(value.clone()))
        .transpose()?;

    let mut rest = object.clone();
    rest.remove(GOAL_STORE_KEY);
    rest.remove(PLAN_STORE_KEY);

    let has_run = rest.get("requestId").is_some_and(Value::is_string)
        && rest.get("sessionId").is_some_and(Value::is_string)
        && rest.get("status").is_some_and(Value::is_string);
    if has_run {
        return Ok(DecodedCheckpoint {
            checkpoint: Some(Value::Object(rest)),
            goal,
            plan,
        });
    }
    if goal.is_some() || plan.is_some() {
        return Ok(DecodedCheckpoint {
            checkpoint: None,
            goal,
            plan,
        });
    }
    Ok(DecodedCheckpoint {
        checkpoint: Some(raw.clone()),
        goal: None,
        plan: None,
    })
}

/// Node's snapshot richness score, used to reject shorter/older snapshots
/// during hydrate.
pub fn snapshot_richness(snapshot: &MemorySnapshot) -> u64 {
    (snapshot.ui_messages.len() as u64) * 1_000_000
        + (snapshot.llm_messages.len() as u64) * 1_000
        + u64::from(snapshot.checkpoint.is_some())
}

/// Pick the richer of two snapshots; ties keep `a`, matching Node.
pub fn pick_richer_snapshot(
    a: Option<MemorySnapshot>,
    b: Option<MemorySnapshot>,
) -> Option<MemorySnapshot> {
    match (a, b) {
        (Some(a), Some(b)) if snapshot_richness(&b) > snapshot_richness(&a) => Some(b),
        (Some(a), _) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

/// Durable PG payload for one snapshot.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredMemory {
    pub llm_messages: Vec<LlmMessage>,
    pub ui_messages: Vec<SessionMessage>,
    pub checkpoint: Option<Value>,
    pub goal: Option<SessionGoal>,
    pub plan: Option<SessionPlan>,
}

impl StoredMemory {
    /// Convert a raw row into the typed snapshot.
    pub fn from_row(
        llm_messages: Value,
        ui_messages: Value,
        checkpoint: Option<Value>,
    ) -> Result<MemorySnapshot, serde_json::Error> {
        let decoded = decode_checkpoint_from_pg(checkpoint.as_ref())?;
        Ok(MemorySnapshot {
            llm_messages: serde_json::from_value(llm_messages)?,
            ui_messages: serde_json::from_value(ui_messages)?,
            checkpoint: decoded.checkpoint,
            goal: decoded.goal,
            plan: decoded.plan,
        })
    }
}

/// PG-only session-memory repository with Node's owner-resolution rule.
#[derive(Clone)]
pub struct SessionMemoryService {
    sessions: SessionRepository,
    memory: SessionMemoryRepository,
}

impl SessionMemoryService {
    /// Build both repositories from one connected [`Db`].
    pub fn new(db: Db) -> Self {
        let sessions = SessionRepository::new(db.clone());
        let memory = SessionMemoryRepository::new(db);
        Self { sessions, memory }
    }
    /// Read one snapshot scoped to `(sessionId, userId)`. A missing session or
    /// row is `Ok(None)`.
    pub async fn read(
        &self,
        session_id: &str,
        user_id: &str,
    ) -> Result<Option<MemorySnapshot>, MemoryError> {
        let Some(row) = self.memory.get(session_id, user_id).await? else {
            return Ok(None);
        };
        Ok(Some(StoredMemory::from_row(
            row.llm_messages,
            row.ui_messages,
            row.checkpoint,
        )?))
    }

    /// Upsert a snapshot. The row's `userId` is always the session owner, not
    /// the caller's argument; a missing session is a no-op unless `strict`.
    pub async fn write(
        &self,
        session_id: &str,
        snapshot: &MemorySnapshot,
        strict: bool,
    ) -> Result<bool, MemoryError> {
        let Some(owner) = self.sessions.owner_user_id(session_id).await? else {
            if strict {
                return Err(MemoryError::SessionNotFound(session_id.to_owned()));
            }
            return Ok(false);
        };
        let checkpoint = encode_checkpoint_for_pg(
            snapshot.checkpoint.as_ref(),
            snapshot.goal.as_ref(),
            snapshot.plan.as_ref(),
        )?;
        let input = SessionMemoryUpsert {
            session_id: session_id.to_owned(),
            user_id: owner,
            llm_messages: serde_json::to_value(&snapshot.llm_messages)?,
            ui_messages: serde_json::to_value(&snapshot.ui_messages)?,
            checkpoint,
        };
        self.memory.upsert(input).await?;
        Ok(true)
    }

    /// Delete one user's snapshot; a missing row is `false`.
    pub async fn purge(&self, session_id: &str, user_id: &str) -> Result<bool, MemoryError> {
        Ok(self.memory.delete(session_id, user_id).await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn goal() -> SessionGoal {
        serde_json::from_value(json!({
            "objective": "ship the rewrite",
            "status": "active",
            "startedAt": "2026-12-13T00:00:00.000Z",
            "updatedAt": "2026-12-13T00:00:00.000Z",
            "tokensUsed": 12,
            "timeUsedSeconds": 1.5,
            "iterationCount": 1
        }))
        .expect("goal")
    }

    fn plan() -> SessionPlan {
        serde_json::from_value(json!({
            "id": "p1",
            "sessionId": "s1",
            "kind": "project",
            "title": "Rust",
            "objective": "port",
            "status": "active",
            "todos": [],
            "planDir": ".waw/plans/p1",
            "createdAt": "2026-12-13T00:00:00.000Z",
            "updatedAt": "2026-12-13T00:00:00.000Z"
        }))
        .expect("plan")
    }

    #[test]
    fn checkpoint_and_sidecars_round_trip_like_node() {
        let checkpoint = json!({
            "requestId": "r1",
            "sessionId": "s1",
            "status": "running",
            "messages": []
        });
        let encoded = encode_checkpoint_for_pg(Some(&checkpoint), Some(&goal()), Some(&plan()))
            .expect("encode")
            .expect("some");
        assert_eq!(
            encoded[GOAL_STORE_KEY]["objective"],
            json!("ship the rewrite")
        );
        assert_eq!(encoded[PLAN_STORE_KEY]["id"], json!("p1"));
        assert_eq!(encoded["requestId"], json!("r1"));

        let decoded = decode_checkpoint_from_pg(Some(&encoded)).expect("decode");
        assert_eq!(
            decoded.checkpoint.expect("checkpoint")["requestId"],
            json!("r1")
        );
        assert_eq!(decoded.goal.expect("goal").objective, "ship the rewrite");
        assert_eq!(decoded.plan.expect("plan").id, "p1");
    }

    #[test]
    fn sidecar_only_decode_has_no_run_checkpoint() {
        let encoded = encode_checkpoint_for_pg(None, Some(&goal()), None).expect("encode");
        let encoded = encoded.expect("sidecar");
        assert!(encoded.get("requestId").is_none());
        let decoded = decode_checkpoint_from_pg(Some(&encoded)).expect("decode");
        assert!(decoded.checkpoint.is_none());
        assert!(decoded.goal.is_some());
        assert!(decoded.plan.is_none());
    }

    #[test]
    fn unknown_json_is_preserved_as_the_checkpoint() {
        let raw = json!({"custom": true});
        let decoded = decode_checkpoint_from_pg(Some(&raw)).expect("decode");
        assert_eq!(decoded.checkpoint, Some(raw));
        assert!(decoded.goal.is_none());
    }

    #[test]
    fn empty_checkpoint_encodes_to_null() {
        assert!(encode_checkpoint_for_pg(None, None, None)
            .expect("encode")
            .is_none());
        assert_eq!(
            decode_checkpoint_from_pg(None).expect("decode"),
            DecodedCheckpoint::default()
        );
    }

    #[test]
    fn richer_snapshot_wins_and_ties_keep_the_first() {
        let empty = MemorySnapshot::default();
        let with_ui = MemorySnapshot {
            ui_messages: vec![serde_json::from_value(json!({
                "id": "m1",
                "role": "user",
                "text": "hi",
                "createdAt": "2026-12-13T00:00:00.000Z"
            }))
            .expect("message")],
            ..MemorySnapshot::default()
        };
        assert!(snapshot_richness(&with_ui) > snapshot_richness(&empty));
        assert_eq!(
            pick_richer_snapshot(Some(empty.clone()), Some(with_ui.clone())),
            Some(with_ui.clone())
        );
        assert_eq!(
            pick_richer_snapshot(Some(with_ui.clone()), Some(with_ui.clone())),
            Some(with_ui)
        );
    }
}
