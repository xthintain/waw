//! Prisma- and Node-compatible identifiers.
//!
//! Prisma's `cuid()` default is the npm `cuid` v1 shape:
//! `c` + 8-char base36 timestamp + 4-char base36 counter + 4-char fingerprint
//! plus 8-char base36 random, 25 characters in total. The counter is
//! process-wide and strictly increasing within the same millisecond, which is
//! what keeps IDs from two inserts in one millisecond sortable/unique.
//!
//! `WawSession.id` is *not* a CUID: Node generates `s` plus 10 lowercase hex
//! characters from a UUID. Workspace projects (`wp` + 12 hex) and remote
//! targets (`rt-` + 10 hex) are application-generated the same way.
//!
//! Tests intentionally use a format regex plus uniqueness/monotonic checks
//! instead of a golden vector: timestamps and counters change on every run.

use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use uuid::Uuid;

const BASE36: u128 = 36;
const COUNTER_BLOCK: u128 = 36 * 36 * 36 * 36; // 1_679_616
const RANDOM_BLOCK: u128 = 36u128.pow(8);

/// Generator for Prisma-compatible CUID v1 identifiers.
///
/// A single instance keeps its own counter and fingerprint. Production code
/// uses the process-wide [`cuid`] helper; tests construct their own instance
/// to exercise the same-millisecond counter deterministically.
#[derive(Debug)]
pub struct CuidGenerator {
    counter: AtomicU64,
    fingerprint: String,
}

impl Default for CuidGenerator {
    fn default() -> Self {
        Self::new()
    }
}

impl CuidGenerator {
    /// Create a generator with a fresh counter and process fingerprint.
    pub fn new() -> Self {
        Self {
            counter: AtomicU64::new(0),
            fingerprint: process_fingerprint(),
        }
    }

    /// Generate a CUID for the current clock.
    pub fn next(&self) -> String {
        self.next_at(now_millis())
    }

    /// Generate a CUID for an explicit timestamp (milliseconds since epoch).
    ///
    /// Public so tests can force one millisecond and assert the counter
    /// segment is strictly monotonic.
    pub fn next_at(&self, timestamp_ms: u64) -> String {
        let timestamp = encode_base36(u128::from(timestamp_ms), 8);
        let counter_raw = self.counter.fetch_add(1, Ordering::Relaxed) + 1;
        let counter = encode_base36(u128::from(counter_raw) % COUNTER_BLOCK, 4);
        let random = encode_base36(Uuid::new_v4().as_u128() % RANDOM_BLOCK, 8);
        format!(
            "c{timestamp}{counter}{fingerprint}{random}",
            fingerprint = self.fingerprint
        )
    }
}

/// Process-wide Prisma-compatible CUID.
pub fn cuid() -> String {
    static GENERATOR: OnceLock<CuidGenerator> = OnceLock::new();
    GENERATOR.get_or_init(CuidGenerator::new).next()
}

/// Node `PrismaSessionStore` id: `s` + first 10 hex chars of a UUID.
pub fn session_id() -> String {
    random_hex_id("s", 10)
}

/// Node `WorkspaceProjectsStore` id: `wp` + first 12 hex chars of a UUID.
pub fn workspace_project_id() -> String {
    random_hex_id("wp", 12)
}

/// Node `RemoteTargetsStore` id: `rt-` + first 10 hex chars of a UUID.
pub fn remote_target_id() -> String {
    random_hex_id("rt-", 10)
}

/// Canonical lowercase UUID v4 string, matching Prisma's `uuid()` default.
pub fn new_uuid() -> String {
    Uuid::new_v4().to_string()
}

fn random_hex_id(prefix: &str, hex_chars: usize) -> String {
    let simple = Uuid::new_v4().simple().to_string();
    format!("{prefix}{}", &simple[..hex_chars])
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn encode_base36(mut value: u128, min_width: usize) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".repeat(min_width.max(1));
    }
    let mut digits = Vec::with_capacity(min_width.max(1));
    while value > 0 {
        digits.push(DIGITS[(value % BASE36) as usize]);
        value /= BASE36;
    }
    while digits.len() < min_width {
        digits.push(b'0');
    }
    digits.reverse();
    String::from_utf8(digits).expect("base36 digits are ASCII")
}

fn process_fingerprint() -> String {
    // cuid v1's fingerprint is two hostname characters plus two pid characters.
    // Rust `std` has no hostname API (and this crate must not gain a libc
    // dependency), so fingerprint the pid plus a per-process seed instead. The
    // wire format is unchanged: four base36 characters.
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::process::id().hash(&mut hasher);
    now_millis().hash(&mut hasher);
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.subsec_nanos())
        .unwrap_or(0)
        .hash(&mut hasher);
    encode_base36(u128::from(hasher.finish() % (COUNTER_BLOCK as u64)), 4)
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use regex::Regex;

    use super::*;

    fn cuid_regex() -> Regex {
        Regex::new(r"^c[0-9a-z]{24}$").expect("valid regex")
    }

    #[test]
    fn cuid_matches_prisma_v1_shape() {
        let regex = cuid_regex();
        let generator = CuidGenerator::new();
        for _ in 0..100 {
            let id = generator.next();
            assert_eq!(id.len(), 25, "cuid {id:?} must be 25 characters");
            assert!(regex.is_match(&id), "cuid {id:?} must match the v1 regex");
            assert!(id.starts_with('c'));
            assert!(id[1..9].chars().all(|c| c.is_ascii_alphanumeric()));
            assert!(id[9..13].chars().all(|c| c.is_ascii_alphanumeric()));
            assert!(id[13..17].chars().all(|c| c.is_ascii_alphanumeric()));
            assert!(id[17..].chars().all(|c| c.is_ascii_alphanumeric()));
        }
    }

    #[test]
    fn cuid_timestamp_segment_encodes_the_clock() {
        let generator = CuidGenerator::new();
        let timestamp_ms = 1_700_000_000_123u64;
        let id = generator.next_at(timestamp_ms);
        assert_eq!(&id[1..9], encode_base36(u128::from(timestamp_ms), 8));
    }

    #[test]
    fn ten_thousand_cuids_are_unique() {
        let generator = CuidGenerator::new();
        let mut seen = HashSet::with_capacity(10_000);
        for _ in 0..10_000 {
            assert!(seen.insert(generator.next()), "duplicate cuid generated");
        }
    }

    #[test]
    fn same_millisecond_counter_is_strictly_monotonic() {
        let generator = CuidGenerator::new();
        let fixed_ms = 1_700_000_000_000u64;
        let mut previous = 0u128;
        for index in 0..10_000 {
            let id = generator.next_at(fixed_ms);
            assert!(cuid_regex().is_match(&id));
            let counter = u128::from_str_radix(&id[9..13], 36).expect("counter is base36");
            assert!(
                counter > previous,
                "counter must increase within one millisecond (index {index})"
            );
            previous = counter;
        }
    }

    #[test]
    fn counter_wraps_inside_four_base36_characters() {
        let generator = CuidGenerator::new();
        // The next call increments to exactly `COUNTER_BLOCK`, which must wrap
        // back to the zero block instead of growing a fifth character.
        generator
            .counter
            .store((COUNTER_BLOCK as u64) - 1, Ordering::Relaxed);
        let first = generator.next_at(1_700_000_000_000);
        let second = generator.next_at(1_700_000_000_000);
        assert_eq!(first.len(), 25);
        assert_eq!(second.len(), 25);
        assert_eq!(&first[9..13], "0000");
        assert_eq!(&second[9..13], "0001");
        assert!(cuid_regex().is_match(&first));
        assert!(cuid_regex().is_match(&second));
    }

    #[test]
    fn session_ids_match_node_shape() {
        let regex = Regex::new(r"^s[0-9a-f]{10}$").expect("valid regex");
        let mut seen = HashSet::new();
        for _ in 0..1_000 {
            let id = session_id();
            assert!(regex.is_match(&id), "session id {id:?}");
            assert!(seen.insert(id));
        }
    }

    #[test]
    fn workspace_project_ids_match_node_shape() {
        let regex = Regex::new(r"^wp[0-9a-f]{12}$").expect("valid regex");
        assert!(regex.is_match(&workspace_project_id()));
    }

    #[test]
    fn remote_target_ids_match_node_shape() {
        let regex = Regex::new(r"^rt-[0-9a-f]{10}$").expect("valid regex");
        assert!(regex.is_match(&remote_target_id()));
    }

    #[test]
    fn uuids_are_canonical_v4() {
        let regex =
            Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
                .expect("valid regex");
        for _ in 0..100 {
            assert!(regex.is_match(&new_uuid()));
        }
    }

    #[test]
    fn base36_encoding_pads_and_encodes() {
        assert_eq!(encode_base36(0, 4), "0000");
        assert_eq!(encode_base36(35, 2), "0z");
        assert_eq!(encode_base36(36, 2), "10");
        assert_eq!(encode_base36(1_679_615, 4), "zzzz");
    }
}
