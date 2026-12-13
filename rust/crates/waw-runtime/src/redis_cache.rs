//! Redis L2 snapshot cache, matching Node's `waw:mem:<userId>:<sessionId>`
//! key and 7-day TTL.
//!
//! Redis is always optional at runtime: connection failures are returned as
//! [`CacheError`], which callers degrade to L1 + PG rather than failing a run.
//! The serialized shape is the camelCase `MemorySnapshot` shared with Node's
//! `JSON.stringify(snapshot)`.

use redis::aio::ConnectionManager;
use redis::AsyncCommands;
use waw_agent::BoxFuture;
use waw_db::MemorySnapshot;

use crate::memory::{CacheError, SnapshotCache};

/// Node's `REDIS_TTL_SEC`: 7 days.
pub const DEFAULT_REDIS_TTL_SECONDS: u64 = 7 * 24 * 60 * 60;

/// Exactly `waw:mem:${userId}:${sessionId}`.
pub fn memory_redis_key(user_id: &str, session_id: &str) -> String {
    format!("waw:mem:{user_id}:{session_id}")
}

/// A `SnapshotCache` backed by one multiplexed Redis connection.
#[derive(Clone)]
pub struct RedisSnapshotCache {
    connection: ConnectionManager,
    ttl_seconds: u64,
}

impl RedisSnapshotCache {
    /// Connect to `redis://host:port` (or a full Redis URL) with Node's default
    /// 7-day TTL. Callers should treat an error as "L2 disabled".
    pub async fn connect(url: &str) -> Result<Self, CacheError> {
        Self::connect_with_ttl(url, DEFAULT_REDIS_TTL_SECONDS).await
    }

    /// Connect with an explicit TTL in seconds.
    pub async fn connect_with_ttl(url: &str, ttl_seconds: u64) -> Result<Self, CacheError> {
        let client = redis::Client::open(url)
            .map_err(|error| CacheError::new(format!("redis client: {error}")))?;
        let connection = client
            .get_connection_manager()
            .await
            .map_err(|error| CacheError::new(format!("redis connect: {error}")))?;
        Ok(Self {
            connection,
            ttl_seconds,
        })
    }

    /// Build from an already-established connection (tests / shared clients).
    pub fn from_connection(connection: ConnectionManager, ttl_seconds: u64) -> Self {
        Self {
            connection,
            ttl_seconds,
        }
    }

    /// Configured TTL in seconds.
    pub fn ttl_seconds(&self) -> u64 {
        self.ttl_seconds
    }
}

impl SnapshotCache for RedisSnapshotCache {
    fn get(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<Option<MemorySnapshot>, CacheError>> {
        let mut connection = self.connection.clone();
        let key = memory_redis_key(&user_id, &session_id);
        Box::pin(async move {
            let raw: Option<String> = connection
                .get(key)
                .await
                .map_err(|error| CacheError::new(format!("redis get: {error}")))?;
            match raw {
                None => Ok(None),
                Some(raw) => serde_json::from_str(&raw)
                    .map(Some)
                    .map_err(|error| CacheError::new(format!("redis snapshot decode: {error}"))),
            }
        })
    }

    fn set(
        &self,
        session_id: String,
        user_id: String,
        snapshot: MemorySnapshot,
    ) -> BoxFuture<'static, Result<(), CacheError>> {
        let mut connection = self.connection.clone();
        let key = memory_redis_key(&user_id, &session_id);
        let ttl = self.ttl_seconds;
        Box::pin(async move {
            let payload = serde_json::to_string(&snapshot)
                .map_err(|error| CacheError::new(format!("redis snapshot encode: {error}")))?;
            let _: () = connection
                .set_ex(key, payload, ttl)
                .await
                .map_err(|error| CacheError::new(format!("redis set: {error}")))?;
            Ok(())
        })
    }

    fn delete(
        &self,
        session_id: String,
        user_id: String,
    ) -> BoxFuture<'static, Result<(), CacheError>> {
        let mut connection = self.connection.clone();
        let key = memory_redis_key(&user_id, &session_id);
        Box::pin(async move {
            let _: () = connection
                .del(key)
                .await
                .map_err(|error| CacheError::new(format!("redis delete: {error}")))?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_matches_node() {
        assert_eq!(
            memory_redis_key("user-1", "session-2"),
            "waw:mem:user-1:session-2"
        );
    }

    #[test]
    fn ttl_is_seven_days() {
        assert_eq!(DEFAULT_REDIS_TTL_SECONDS, 604_800);
    }

    #[test]
    fn snapshot_roundtrips_as_camel_case() {
        let snapshot = MemorySnapshot::default();
        let json = serde_json::to_string(&snapshot).expect("json");
        assert_eq!(
            json,
            r#"{"llmMessages":[],"uiMessages":[],"checkpoint":null}"#
        );
        let decoded: MemorySnapshot = serde_json::from_str(&json).expect("decode");
        assert_eq!(decoded, snapshot);
    }
}
