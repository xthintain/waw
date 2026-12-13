//! Wall-clock port used to stamp install records and slot state.
//!
//! Mirrors `waw-workflow`'s clock: tests pin timestamps instead of depending
//! on the host clock. `now_iso8601` matches JS
//! `Date.prototype.toISOString()`: UTC with milliseconds and a trailing `Z`.

use chrono::{SecondsFormat, Utc};

/// Source of wall-clock timestamps.
pub trait Clock: Send + Sync {
    /// Current time as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
    fn now_iso8601(&self) -> String;

    /// Current Unix time in milliseconds (`Date.now()`).
    fn now_millis(&self) -> i64;
}

/// Production clock backed by the system wall clock.
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_iso8601(&self) -> String {
        Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
    }

    fn now_millis(&self) -> i64 {
        Utc::now().timestamp_millis()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_clock_uses_iso_utc_millis() {
        let stamp = SystemClock.now_iso8601();
        assert!(stamp.ends_with('Z'), "stamp must be UTC: {stamp}");
        assert_eq!(stamp.len(), 24, "stamp must carry milliseconds: {stamp}");
    }
}
