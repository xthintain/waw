//! Prisma `DateTime` compatibility.
//!
//! Prisma's PostgreSQL DDL uses `TIMESTAMP(3)` (timestamp **without** time
//! zone), not `timestamptz`. Rows therefore decode as
//! [`chrono::NaiveDateTime`]. JavaScript `Date#toISOString()` always renders
//! UTC with exactly three fractional digits and a `Z`; Rust must do the same
//! instead of assuming an offset-aware timestamp.
//!
//! Writes truncate to milliseconds before binding: PostgreSQL rounds a
//! `TIMESTAMP(3)` fractional value, while JavaScript `Date` already only has
//! milliseconds. Truncating in Rust keeps a value that came from an ISO string
//! byte-identical after the round-trip.

use chrono::{DateTime, NaiveDateTime, SecondsFormat, Timelike, Utc};

use crate::error::DbError;

/// Current UTC time truncated to the millisecond precision of `TIMESTAMP(3)`.
pub fn now_utc() -> NaiveDateTime {
    truncate_to_millis(Utc::now().naive_utc())
}

/// Drop sub-millisecond digits (Prisma stores `TIMESTAMP(3)`).
pub fn truncate_to_millis(value: NaiveDateTime) -> NaiveDateTime {
    let nanos = value.nanosecond();
    let millis = nanos / 1_000_000;
    value.with_nanosecond(millis * 1_000_000).unwrap_or(value)
}

/// Serialize like Prisma/Node: UTC ISO-8601, millisecond precision, `Z`.
///
/// Example: `2026-01-02T03:04:05.006Z` (always three fractional digits).
pub fn format_prisma_datetime(value: &NaiveDateTime) -> String {
    value.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Parse an RFC 3339 / ISO-8601 timestamp with an explicit offset and convert
/// it to the naive UTC value Prisma stores.
pub fn parse_rfc3339_utc(raw: &str) -> Result<NaiveDateTime, DbError> {
    let parsed = DateTime::parse_from_rfc3339(raw)
        .map_err(|err| DbError::Config(format!("invalid RFC 3339 timestamp {raw:?}: {err}")))?;
    Ok(truncate_to_millis(parsed.with_timezone(&Utc).naive_utc()))
}

#[cfg(test)]
mod tests {
    use chrono::{NaiveDate, TimeZone, Utc};

    use super::*;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32, ms: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, mo, d)
            .expect("date")
            .and_hms_milli_opt(h, mi, s, ms)
            .expect("time")
    }

    #[test]
    fn formats_utc_with_z_and_three_fractional_digits() {
        assert_eq!(
            format_prisma_datetime(&at(2026, 1, 2, 3, 4, 5, 6)),
            "2026-01-02T03:04:05.006Z"
        );
        assert_eq!(
            format_prisma_datetime(&at(2026, 1, 2, 3, 4, 5, 0)),
            "2026-01-02T03:04:05.000Z"
        );
        assert_eq!(
            format_prisma_datetime(&at(2026, 12, 31, 23, 59, 59, 999)),
            "2026-12-31T23:59:59.999Z"
        );
    }

    #[test]
    fn truncates_sub_millisecond_digits() {
        let precise = NaiveDate::from_ymd_opt(2026, 1, 2)
            .expect("date")
            .and_hms_nano_opt(3, 4, 5, 123_456_789)
            .expect("time");
        assert_eq!(
            format_prisma_datetime(&truncate_to_millis(precise)),
            "2026-01-02T03:04:05.123Z"
        );
    }

    #[test]
    fn parses_offsets_into_naive_utc() {
        assert_eq!(
            parse_rfc3339_utc("2026-01-02T05:04:05.006+02:00").expect("parse"),
            at(2026, 1, 2, 3, 4, 5, 6)
        );
        assert_eq!(
            parse_rfc3339_utc("2026-01-02T03:04:05.006Z").expect("parse"),
            at(2026, 1, 2, 3, 4, 5, 6)
        );
        assert_eq!(
            format_prisma_datetime(&parse_rfc3339_utc("2026-01-02T03:04:05.006Z").expect("parse")),
            "2026-01-02T03:04:05.006Z"
        );
    }

    #[test]
    fn rejects_timestamps_without_offset() {
        assert!(parse_rfc3339_utc("2026-01-02 03:04:05").is_err());
    }

    #[test]
    fn now_is_truncated_to_milliseconds() {
        let now = now_utc();
        assert_eq!(now.nanosecond() % 1_000_000, 0);
    }

    #[test]
    fn epoch_round_trips() {
        let epoch = Utc.timestamp_opt(0, 0).single().expect("epoch").naive_utc();
        assert_eq!(format_prisma_datetime(&epoch), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            parse_rfc3339_utc("1970-01-01T00:00:00.000Z").expect("parse"),
            epoch
        );
    }
}
