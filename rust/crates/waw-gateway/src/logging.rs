//! Logging with a pathname-only guarantee.
//!
//! The Node gateway logs `req.url`, which contains `?token=` on `/agent`
//! upgrades (AUDIT A-14/RT-10). The Rust gateway records request logs through
//! this module and only ever hands it [`LogRecord::pathname`] — never the full
//! URI, never headers, never a token. [`CaptureSink`] exists so tests can
//! assert that invariant over every record the process emits.
//!
//! The default sink emits one JSON line per record through `tracing`.

use std::sync::Mutex;

use serde::Serialize;

/// `LOG_SERVICE` value for the gateway process.
pub const LOG_SERVICE: &str = "gateway";

/// Structured log levels used by gateway records.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

/// One structured gateway log record.
///
/// `pathname` is deliberately a plain path (`/agent`, `/api/sessions`). The
/// query string is not a field and must never be folded into it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LogRecord {
    pub service: &'static str,
    pub level: LogLevel,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pathname: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl LogRecord {
    /// One completed HTTP request. `pathname` must already be query-free.
    pub fn access(
        request_id: impl Into<String>,
        method: impl Into<String>,
        pathname: impl Into<String>,
        status: u16,
        ms: u64,
    ) -> Self {
        Self {
            service: LOG_SERVICE,
            level: LogLevel::Info,
            event: "http.request.done".to_owned(),
            request_id: Some(request_id.into()),
            method: Some(method.into()),
            pathname: Some(pathname.into()),
            status: Some(status),
            ms: Some(ms),
            detail: None,
        }
    }

    /// One non-access event (guard rejection, WS upgrade, proxy failure).
    pub fn event(
        level: LogLevel,
        event: impl Into<String>,
        request_id: Option<String>,
        pathname: Option<String>,
        detail: Option<String>,
    ) -> Self {
        Self {
            service: LOG_SERVICE,
            level,
            event: event.into(),
            request_id,
            method: None,
            pathname,
            status: None,
            ms: None,
            detail,
        }
    }
}

/// Destination for gateway records.
///
/// Implementations must not re-expand a record into a full URI; the struct has
/// no query field, which is the design-level guard behind SPEC §1.6.
pub trait LogSink: Send + Sync + 'static {
    fn record(&self, record: &LogRecord);
}

/// Default sink: serialize the record and emit it through `tracing`.
#[derive(Debug, Default, Clone, Copy)]
pub struct TracingSink;

impl LogSink for TracingSink {
    fn record(&self, record: &LogRecord) {
        let line = serde_json::to_string(record).unwrap_or_else(|_| {
            "{\"service\":\"gateway\",\"level\":\"error\",\"event\":\"log.serialize.failed\"}"
                .to_owned()
        });
        match record.level {
            LogLevel::Error => tracing::error!(target: "waw_gateway", "{line}"),
            LogLevel::Warn => tracing::warn!(target: "waw_gateway", "{line}"),
            LogLevel::Info => tracing::info!(target: "waw_gateway", "{line}"),
            LogLevel::Debug => tracing::debug!(target: "waw_gateway", "{line}"),
        }
    }
}

/// In-memory sink used by tests to inspect exactly what would be logged.
#[derive(Debug, Default)]
pub struct CaptureSink {
    records: Mutex<Vec<LogRecord>>,
}

impl CaptureSink {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn records(&self) -> Vec<LogRecord> {
        self.records
            .lock()
            .expect("capture sink mutex poisoned")
            .clone()
    }

    /// The records rendered exactly as the default sink would log them.
    pub fn json_lines(&self) -> Vec<String> {
        self.records()
            .iter()
            .map(|record| serde_json::to_string(record).expect("record serializes"))
            .collect()
    }

    pub fn clear(&self) {
        self.records
            .lock()
            .expect("capture sink mutex poisoned")
            .clear();
    }
}

impl LogSink for CaptureSink {
    fn record(&self, record: &LogRecord) {
        self.records
            .lock()
            .expect("capture sink mutex poisoned")
            .push(record.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_has_no_query_string_field() {
        let record = LogRecord::access("req-1", "GET", "/agent", 101, 3);
        let json = serde_json::to_string(&record).unwrap();
        assert!(json.contains("\"pathname\":\"/agent\""));
        assert!(!json.contains('?'));
        assert!(!json.to_ascii_lowercase().contains("token"));
    }

    #[test]
    fn capture_sink_keeps_records_in_order() {
        let sink = CaptureSink::new();
        sink.record(&LogRecord::access("a", "GET", "/health", 200, 1));
        sink.record(&LogRecord::event(
            LogLevel::Warn,
            "auth.guard.reject",
            Some("b".to_owned()),
            Some("/api/sessions".to_owned()),
            Some("missing bearer token".to_owned()),
        ));
        let records = sink.records();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].pathname.as_deref(), Some("/health"));
        assert_eq!(records[1].event, "auth.guard.reject");
    }
}
