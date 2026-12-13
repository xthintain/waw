//! Shared test doubles: an in-memory `UserStore` and a fixed clock.
//!
//! The in-memory store mirrors the Node unit-test repository
//! (`services/auth-service/test/auth.service.test.ts`) and can optionally
//! rendezvous every `find_by_id` call on a barrier so the N-way concurrent
//! refresh test is deterministic.
#![allow(dead_code)]

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::Barrier;
use waw_auth::config::{AuthConfig, ENV_JWT_SECRET};
use waw_auth::service::{AuthService, Clock};
use waw_auth::store::{StoreFuture, UserStore};
use waw_db::{CreateUserInput, DbError, UserRecord};

/// Secret used by every service test.
pub const TEST_SECRET: &str = "test-secret-with-enough-entropy-aaaaaaaaaaaaaa";
/// Password accepted by the policy and present in the Node hash fixture.
pub const PASSWORD: &str = "password1";

/// Node bcrypt cost-10 hash of `password1` (generated with the npm `bcrypt`
/// package, the same implementation the TypeScript service uses).
pub const NODE_HASH_PASSWORD1: &str =
    "$2b$10$b8n92ZpZTvejfyfTk52EzOcfFQd6hbLZ3Jbf.eqajpiOluByQHsvi";

/// Node bcrypt cost-10 hash of `"a"*99 + "1"` (100 bytes).
pub const NODE_HASH_PW100: &str = "$2b$10$R6k7oBdCE/1UlDmlJ.Fi7e1/luZIyVeX78bLhFsD4Hct9g6MudS3q";

/// Node bcrypt cost-10 hash of `CJK24` (exactly 72 UTF-8 bytes).
pub const NODE_HASH_CJK24: &str = "$2b$10$FYpPSq4DVPQdP6jXxDVHSu6d1GRYE5y.uGxMh8aksIY7X74ZHgbwO";

/// 24 copies of U+5BC6: 24 JS characters and exactly 72 UTF-8 bytes.
pub const CJK24: &str = "密密密密密密密密密密密密密密密密密密密密密密密密";

/// Node-signed HS256 access token (`type=access`, 10-year TTL) using
/// `TEST_SECRET`. Verifying it proves Node → Rust compatibility.
pub const NODE_ACCESS_TOKEN: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1LW5vZGUtMSIsImVtYWlsIjoibm9kZUBleGFtcGxlLmNvbSIsInR5cGUiOiJhY2Nlc3MiLCJqdGkiOiJqdGktbm9kZS1hY2Nlc3MiLCJpYXQiOjE3OTcxMjkzNjksImV4cCI6MjExMjQ4OTM2OX0.n6r5n_XaqCwkw7B0HoouIXyuOrre1N-AokyGM_TA5uE";

/// Node-signed refresh token for the same user.
pub const NODE_REFRESH_TOKEN: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1LW5vZGUtMSIsImVtYWlsIjoibm9kZUBleGFtcGxlLmNvbSIsInR5cGUiOiJyZWZyZXNoIiwianRpIjoianRpLW5vZGUtcmVmcmVzaCIsImlhdCI6MTc5NzEyOTM2OSwiZXhwIjoyMTEyNDg5MzY5fQ.mqS4cvripmvk_ZbSCkONzAqq5Hqe0NEg7kh14VfFjaE";

/// `iat` of the Node fixtures.
pub const NODE_JWT_IAT: i64 = 1_797_129_369;
/// `exp` of the Node fixtures.
pub const NODE_JWT_EXP: i64 = 2_112_489_369;

/// Build a config from explicit environment entries (secret included).
pub fn config_with(entries: &[(&str, &str)]) -> Arc<AuthConfig> {
    let owned: Vec<(String, String)> = entries
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect();
    Arc::new(
        AuthConfig::from_lookup(move |name| {
            owned
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        })
        .expect("test config"),
    )
}

/// Default test config: `TEST_SECRET`, `15m` / `7d` TTLs, no OAuth providers.
pub fn test_config() -> Arc<AuthConfig> {
    config_with(&[(ENV_JWT_SECRET, TEST_SECRET)])
}

/// Config with the given OAuth providers' client ids set.
pub fn config_with_oauth(providers: &[&str]) -> Arc<AuthConfig> {
    let mut entries: Vec<(&str, &str)> = vec![(ENV_JWT_SECRET, TEST_SECRET)];
    for provider in providers {
        match *provider {
            "github" => entries.push(("OAUTH_GITHUB_CLIENT_ID", "gh-client")),
            "google" => entries.push(("OAUTH_GOOGLE_CLIENT_ID", "goog-client")),
            other => panic!("unsupported test provider {other}"),
        }
    }
    config_with(&entries)
}

/// Clock fixed at one instant.
#[derive(Debug, Clone, Copy)]
pub struct FixedClock(pub i64);

impl Clock for FixedClock {
    fn now_unix_seconds(&self) -> i64 {
        self.0
    }
}

/// In-memory [`UserStore`] for service tests.
pub struct MemoryStore {
    users: Mutex<Vec<UserRecord>>,
    next_id: AtomicUsize,
    read_barrier: Mutex<Option<Arc<Barrier>>>,
}

impl MemoryStore {
    /// Store without a read barrier.
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            users: Mutex::new(Vec::new()),
            next_id: AtomicUsize::new(0),
            read_barrier: Mutex::new(None),
        })
    }

    /// Store where every `find_by_id` reads the row first and then waits for
    /// `parties` concurrent readers before returning. That makes all readers
    /// observe the same pre-rotation digest deterministically.
    pub fn with_read_barrier(parties: usize) -> Arc<Self> {
        Arc::new(Self {
            users: Mutex::new(Vec::new()),
            next_id: AtomicUsize::new(0),
            read_barrier: Mutex::new(Some(Arc::new(Barrier::new(parties)))),
        })
    }

    /// Remove the barrier after the deterministic concurrent burst, so later
    /// sequential refreshes do not wait for peers that will never arrive.
    pub fn disable_read_barrier(&self) {
        *self
            .read_barrier
            .lock()
            .expect("read barrier mutex poisoned") = None;
    }

    fn lock_users(&self) -> std::sync::MutexGuard<'_, Vec<UserRecord>> {
        self.users.lock().expect("memory store mutex poisoned")
    }

    /// Insert a record directly (no bcrypt work) and return it.
    pub fn insert(
        &self,
        email: &str,
        password_hash: Option<&str>,
        refresh_token_hash: Option<&str>,
    ) -> UserRecord {
        let id = format!("u{}", self.next_id.fetch_add(1, Ordering::SeqCst) + 1);
        let record = UserRecord {
            id,
            email: email.to_owned(),
            password_hash: password_hash.map(str::to_owned),
            provider: Some("local".to_owned()),
            provider_id: None,
            refresh_token_hash: refresh_token_hash.map(str::to_owned),
            created_at: Default::default(),
            updated_at: Default::default(),
        };
        self.lock_users().push(record.clone());
        record
    }

    /// Synchronous lookup for assertions.
    pub fn find_by_email_sync(&self, email: &str) -> Option<UserRecord> {
        self.lock_users()
            .iter()
            .find(|user| user.email == email)
            .cloned()
    }

    /// Current stored refresh digest for an email.
    pub fn refresh_hash(&self, email: &str) -> Option<String> {
        self.find_by_email_sync(email)
            .and_then(|user| user.refresh_token_hash)
    }

    /// Number of records.
    pub fn count(&self) -> usize {
        self.lock_users().len()
    }
}

impl UserStore for MemoryStore {
    fn find_by_email<'a>(&'a self, email: &'a str) -> StoreFuture<'a, Option<UserRecord>> {
        // The read barrier is intentionally only on `find_by_id`: login must
        // complete before the concurrent refresh requests start.
        Box::pin(async move { Ok(self.find_by_email_sync(email)) })
    }

    fn find_by_id<'a>(&'a self, id: &'a str) -> StoreFuture<'a, Option<UserRecord>> {
        Box::pin(async move {
            let record = self.lock_users().iter().find(|user| user.id == id).cloned();
            self.await_read().await;
            Ok(record)
        })
    }

    fn create<'a>(&'a self, input: CreateUserInput) -> StoreFuture<'a, UserRecord> {
        Box::pin(async move {
            if self
                .lock_users()
                .iter()
                .any(|user| user.email == input.email)
            {
                return Err(DbError::Config("duplicate email".to_owned()));
            }
            let id = format!("u{}", self.next_id.fetch_add(1, Ordering::SeqCst) + 1);
            let record = UserRecord {
                id,
                email: input.email,
                password_hash: input.password_hash,
                provider: input.provider,
                provider_id: input.provider_id,
                refresh_token_hash: None,
                created_at: Default::default(),
                updated_at: Default::default(),
            };
            self.lock_users().push(record.clone());
            Ok(record)
        })
    }

    fn update_refresh_token_hash<'a>(
        &'a self,
        id: &'a str,
        hash: Option<&'a str>,
    ) -> StoreFuture<'a, bool> {
        Box::pin(async move {
            let mut users = self.lock_users();
            let Some(user) = users.iter_mut().find(|user| user.id == id) else {
                return Ok(false);
            };
            user.refresh_token_hash = hash.map(str::to_owned);
            Ok(true)
        })
    }
}

impl MemoryStore {
    async fn await_read(&self) {
        let barrier = self
            .read_barrier
            .lock()
            .expect("read barrier mutex poisoned")
            .clone();
        if let Some(barrier) = barrier {
            barrier.wait().await;
        }
    }
}

/// Assemble a service over the in-memory store and an explicit clock.
pub fn service_with(
    config: Arc<AuthConfig>,
    store: Arc<MemoryStore>,
    clock: Arc<dyn Clock>,
) -> AuthService {
    AuthService::new(config, store, clock)
}
