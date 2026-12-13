//! N=8 concurrent refresh: recorded Node parity (explicit deviation).
//!
//! SPEC allows either compare-and-swap single-use semantics or the Node
//! outcome recorded as a deviation. `waw-db` has no CAS update and T004 may not
//! modify that crate, so this crate preserves Node's behavior:
//!
//! - every concurrent request that reads the same stored digest before any
//!   rotation succeeds and receives a fresh token pair;
//! - because each success overwrites `refreshTokenHash`, only the **last
//!   write's** refresh token remains usable afterwards (all others are
//!   revoked).
//!
//! The barrier in `MemoryStore` makes the read/write interleaving
//! deterministic: all 8 read the pre-rotation digest before any update runs.

mod support;

use std::sync::Arc;

use support::{service_with, test_config, FixedClock, MemoryStore, NODE_HASH_PASSWORD1, PASSWORD};
use waw_auth::token_hash::hash_refresh_token;

const T0: i64 = 1_700_000_000;
const PARALLEL: usize = 8;

#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
async fn eight_parallel_refreshes_leave_exactly_one_usable_token() {
    let store = MemoryStore::with_read_barrier(PARALLEL);
    store.insert("parallel@example.com", Some(NODE_HASH_PASSWORD1), None);
    let service = Arc::new(service_with(
        test_config(),
        store.clone(),
        Arc::new(FixedClock(T0)),
    ));
    let first = service
        .local_login("parallel@example.com", PASSWORD)
        .await
        .expect("login");

    let mut handles = Vec::with_capacity(PARALLEL);
    for _ in 0..PARALLEL {
        let service = Arc::clone(&service);
        let token = first.refresh_token.clone();
        handles.push(tokio::spawn(async move { service.refresh(&token).await }));
    }

    let mut results = Vec::with_capacity(PARALLEL);
    for handle in handles {
        results.push(handle.await.expect("refresh task"));
    }
    let issued: Vec<_> = results
        .into_iter()
        .map(|result| result.expect("Node parity: concurrent reads all succeed"))
        .collect();
    assert_eq!(issued.len(), PARALLEL);

    // Access tokens are stateless: all 8 remain valid until `exp`.
    for result in &issued {
        service
            .verify_access(&result.access_token)
            .expect("access token stays valid");
    }

    // Exactly one issued refresh token matches the digest written last.
    let final_hash = store
        .refresh_hash("parallel@example.com")
        .expect("digest present");
    let matches = issued
        .iter()
        .filter(|result| hash_refresh_token(&result.refresh_token) == final_hash)
        .count();
    assert_eq!(matches, 1, "only the last-written digest survives");

    // Trying each token exactly once yields exactly one successful rotation;
    // every other token is a replay ("refresh token mismatch").
    store.disable_read_barrier();
    let mut usable = 0;
    for result in &issued {
        if service.refresh(&result.refresh_token).await.is_ok() {
            usable += 1;
        }
    }
    assert_eq!(usable, 1);
}
