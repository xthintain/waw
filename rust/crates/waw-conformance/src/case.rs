//! Per-case execution state shared by the HTTP and stream runners.

use crate::compare::Difference;
use crate::error::Error;
use crate::json::JsonValue;

#[derive(Debug, Default)]
pub(crate) struct CaseExecution {
    pub(crate) detail: JsonValue,
    pub(crate) differences: Vec<Difference>,
    pub(crate) errors: Vec<JsonValue>,
    pub(crate) timeout_ms: u64,
}

impl CaseExecution {
    pub(crate) fn new(timeout_ms: u64) -> Self {
        Self {
            detail: JsonValue::Object(Vec::new()),
            differences: Vec::new(),
            errors: Vec::new(),
            timeout_ms,
        }
    }

    pub(crate) fn record_error(&mut self, side: &str, step: Option<&str>, error: &Error) {
        self.errors.push(crate::json_obj! {
            "side" => side,
            "step" => step.map(str::to_owned),
            "kind" => error.kind_str(),
            "message" => error.message.clone(),
        });
    }
}

/// Prefix every diff path, e.g. `/status` → `/steps/register/status`.
pub(crate) fn prefixed(prefix: &str, differences: Vec<Difference>) -> Vec<Difference> {
    differences
        .into_iter()
        .map(|mut difference| {
            difference.path = format!("{prefix}{}", difference.path);
            difference
        })
        .collect()
}
