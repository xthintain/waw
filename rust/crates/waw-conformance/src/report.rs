//! JSON run report (`waw-conformance-report/1`).
//!
//! A report is evidence, so it records the exact commands, both base URLs, the
//! suite and normalization schema versions, the harness version, the finite
//! normalization rules, per-case observations, and bounded diffs. Observations
//! are always normalized first; raw tokens and authorization headers never
//! reach this module.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::json::JsonValue;
use crate::normalize::Normalization;

pub const REPORT_SCHEMA_V1: &str = "waw-conformance-report/1";
pub const HARNESS_NAME: &str = "waw-conformance";

#[derive(Debug, Clone)]
pub struct RunMetadata {
    /// `self-test` or `run`.
    pub mode: String,
    pub suite_name: String,
    pub suite_schema: String,
    pub normalization_schema: String,
    pub baseline_base_url: String,
    pub candidate_base_url: String,
    pub started_unix_ms: u64,
    pub finished_unix_ms: u64,
    pub argv: Vec<String>,
    pub cwd: String,
    /// The gate command that invoked this harness, when one was recorded
    /// (`WAW_CONFORMANCE_COMMAND`). Example:
    /// `bash scripts/rust-conformance/run.sh --self-test`.
    pub gate_command: Option<String>,
}

impl RunMetadata {
    pub fn duration_ms(&self) -> u64 {
        self.finished_unix_ms.saturating_sub(self.started_unix_ms)
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Summary {
    pub cases: usize,
    pub passed: usize,
    pub failed: usize,
    pub errors: usize,
}

impl Summary {
    pub fn record(&mut self, status: &str) {
        self.cases += 1;
        match status {
            "pass" => self.passed += 1,
            "fail" => self.failed += 1,
            _ => self.errors += 1,
        }
    }

    pub fn ok(&self) -> bool {
        self.failed == 0 && self.errors == 0 && self.cases > 0
    }

    pub fn to_json(self) -> JsonValue {
        crate::json_obj! {
            "cases" => self.cases,
            "passed" => self.passed,
            "failed" => self.failed,
            "errors" => self.errors,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Report {
    document: JsonValue,
    summary: Summary,
}

impl Report {
    pub fn document(&self) -> &JsonValue {
        &self.document
    }

    pub fn summary(&self) -> Summary {
        self.summary
    }

    pub fn to_pretty(&self) -> String {
        self.document.to_pretty()
    }

    pub fn write_to(&self, path: &Path) -> Result<PathBuf, crate::error::Error> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|error| {
                    crate::error::Error::io(format!("create {}: {error}", parent.display()))
                })?;
            }
        }
        std::fs::write(path, self.to_pretty()).map_err(|error| {
            crate::error::Error::io(format!("write {}: {error}", path.display()))
        })?;
        Ok(path.to_path_buf())
    }
}

/// Assemble the report document. `cases` must already be normalized.
pub fn build_report(
    metadata: &RunMetadata,
    normalization: &Normalization,
    summary: Summary,
    cases: Vec<JsonValue>,
    notes: Vec<String>,
) -> Report {
    let argv = metadata
        .argv
        .iter()
        .map(|arg| JsonValue::String(arg.clone()))
        .collect::<Vec<_>>();
    let notes = notes.into_iter().map(JsonValue::String).collect::<Vec<_>>();
    let commands = match &metadata.gate_command {
        Some(gate) => crate::json_obj! {
            "gate" => gate.clone(),
            "harnessArgv" => argv,
            "cwd" => metadata.cwd.clone(),
        },
        None => crate::json_obj! {
            "gate" => JsonValue::Null,
            "harnessArgv" => argv,
            "cwd" => metadata.cwd.clone(),
        },
    };
    let document = crate::json_obj! {
        "schema" => REPORT_SCHEMA_V1,
        "mode" => metadata.mode.clone(),
        "harness" => crate::json_obj! {
            "name" => HARNESS_NAME,
            "version" => env!("CARGO_PKG_VERSION"),
        },
        "suite" => crate::json_obj! {
            "name" => metadata.suite_name.clone(),
            "schema" => metadata.suite_schema.clone(),
        },
        "schemas" => crate::json_obj! {
            "report" => REPORT_SCHEMA_V1,
            "suite" => metadata.suite_schema.clone(),
            "normalization" => metadata.normalization_schema.clone(),
        },
        "baseUrls" => crate::json_obj! {
            "baseline" => metadata.baseline_base_url.clone(),
            "candidate" => metadata.candidate_base_url.clone(),
        },
        "commands" => commands,
        "timing" => crate::json_obj! {
            "startedAtUnixMs" => metadata.started_unix_ms,
            "finishedAtUnixMs" => metadata.finished_unix_ms,
            "durationMs" => metadata.duration_ms(),
        },
        "environment" => crate::json_obj! {
            "os" => std::env::consts::OS,
            "arch" => std::env::consts::ARCH,
        },
        "normalization" => normalization.describe(),
        "summary" => summary.to_json(),
        "notes" => notes,
        "cases" => cases,
    };
    Report { document, summary }
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// Redact secrets from a URL before it is recorded: a `?token=` (or
/// `access_token` / `refresh_token`) query value becomes `<redacted>`, and any
/// user-info segment is dropped.
pub fn redact_url(url: &str) -> String {
    let (path, query) = match url.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (url, None),
    };
    let path = match path.split_once("://") {
        Some((scheme, rest)) => match rest.split_once('@') {
            Some((_, host_part)) => format!("{scheme}://{host_part}"),
            None => path.to_owned(),
        },
        None => path.to_owned(),
    };
    let Some(query) = query else {
        return path;
    };
    let redacted = query
        .split('&')
        .map(|pair| {
            let (key, _value) = match pair.split_once('=') {
                Some((key, value)) => (key, value),
                None => (pair, ""),
            };
            if matches!(
                key.to_ascii_lowercase().as_str(),
                "token" | "access_token" | "refresh_token"
            ) {
                format!("{key}=<redacted>")
            } else {
                pair.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("&");
    format!("{path}?{redacted}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_carries_schemas_urls_and_commands() {
        let normalization = Normalization::default();
        let metadata = RunMetadata {
            mode: "self-test".to_owned(),
            suite_name: "selftest".to_owned(),
            suite_schema: crate::suite::SUITE_SCHEMA_V1.to_owned(),
            normalization_schema: crate::normalize::NORMALIZATION_SCHEMA_V1.to_owned(),
            baseline_base_url: "http://127.0.0.1:1".to_owned(),
            candidate_base_url: "http://127.0.0.1:2".to_owned(),
            started_unix_ms: 10,
            finished_unix_ms: 20,
            argv: vec!["waw-conformance".to_owned(), "--self-test".to_owned()],
            cwd: "/tmp".to_owned(),
            gate_command: Some("bash scripts/rust-conformance/run.sh --self-test".to_owned()),
        };
        let mut summary = Summary::default();
        summary.record("pass");
        let report = build_report(&metadata, &normalization, summary, Vec::new(), Vec::new());
        let document = report.document();
        assert_eq!(
            document.object_get("schema").and_then(JsonValue::as_str),
            Some(REPORT_SCHEMA_V1)
        );
        assert_eq!(
            document
                .object_get("baseUrls")
                .and_then(|urls| urls.object_get("baseline"))
                .and_then(JsonValue::as_str),
            Some("http://127.0.0.1:1")
        );
        assert_eq!(
            document
                .object_get("commands")
                .and_then(|commands| commands.object_get("gate"))
                .and_then(JsonValue::as_str),
            Some("bash scripts/rust-conformance/run.sh --self-test")
        );
        assert_eq!(
            document
                .object_get("normalization")
                .and_then(|rules| rules.object_get("schema"))
                .and_then(JsonValue::as_str),
            Some(crate::normalize::NORMALIZATION_SCHEMA_V1)
        );
        assert!(report.summary().ok());
        let round_trip = JsonValue::parse(&report.to_pretty()).unwrap();
        assert_eq!(&round_trip, document);
    }

    #[test]
    fn redacts_token_query_and_userinfo() {
        assert_eq!(
            redact_url("ws://user:pass@host:1/agent?token=abc&x=1"),
            "ws://host:1/agent?token=<redacted>&x=1"
        );
        assert_eq!(
            redact_url("http://host/health?access_token=abc"),
            "http://host/health?access_token=<redacted>"
        );
        assert_eq!(redact_url("http://host/health"), "http://host/health");
    }
}
