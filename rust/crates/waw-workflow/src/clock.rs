//! Wall-clock port used to stamp workflow progress entries.
//!
//! The runner depends on this trait instead of calling the system clock
//! directly so tests (and future deterministic replays) can pin timestamps.
//! Format matches JS `Date.prototype.toISOString()`: UTC with milliseconds
//! and a trailing `Z`.

use chrono::{SecondsFormat, Utc};

/// Source of ISO-8601 UTC timestamps for progress snapshots.
pub trait Clock: Send + Sync {
    /// Current time as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
    fn now_iso8601(&self) -> String;
}

/// Production clock backed by the system wall clock.
#[derive(Clone, Copy, Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_iso8601(&self) -> String {
        Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
    }
}

#[cfg(test)]
mod tests {
    use super::{Clock, SystemClock};

    #[test]
    fn system_clock_uses_iso_utc_millis() {
        let stamp = SystemClock.now_iso8601();
        assert!(stamp.ends_with('Z'), "stamp must be UTC: {stamp}");
        assert_eq!(stamp.len(), 24, "stamp must carry milliseconds: {stamp}");
        assert_eq!(&stamp[4..5], "-");
        assert_eq!(&stamp[10..11], "T");
    }
}
