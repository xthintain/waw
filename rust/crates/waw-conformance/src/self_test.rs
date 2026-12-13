//! Built-in self-test orchestration: two loopback stubs plus the versioned
//! self-test suite, with no external service or credential required.
//!
//! This is the Batch 1 gate (`scripts/rust-conformance/run.sh --self-test`).
//! The positive run must pass; [`run_divergent_self_test`] deliberately points
//! at a drifting candidate and is used by the crate tests to prove the
//! comparator is not a no-op.

use std::time::Duration;

use crate::error::Error;
use crate::harness::{run_suite, HarnessConfig};
use crate::http::BaseUrl;
use crate::report::Report;
use crate::stub::{StubFlavor, StubServer};
use crate::suite::Suite;

/// The committed self-test fixture (`fixtures/self-test-suite.json`).
pub const SELF_TEST_SUITE_JSON: &str = include_str!("../fixtures/self-test-suite.json");

/// Run the self-test against a normal candidate stub.
pub fn run_self_test() -> Result<Report, Error> {
    run_with_candidate(StubFlavor::Candidate)
}

/// Run the same suite against a candidate that returns a drifted `service`
/// value. Every health case must fail; the crate tests assert that.
pub fn run_divergent_self_test() -> Result<Report, Error> {
    run_with_candidate(StubFlavor::Divergent)
}

fn run_with_candidate(candidate_flavor: StubFlavor) -> Result<Report, Error> {
    let suite = Suite::from_json_str(SELF_TEST_SUITE_JSON)?;
    let baseline = StubServer::start(StubFlavor::Baseline)?;
    let candidate = StubServer::start(candidate_flavor)?;

    let config = HarnessConfig {
        baseline: BaseUrl::parse(baseline.base_url())?,
        candidate: BaseUrl::parse(candidate.base_url())?,
        timeout: Duration::from_secs(5),
        mode: "self-test".to_owned(),
        argv: std::env::args().collect(),
        cwd: std::env::current_dir()
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
        gate_command: std::env::var("WAW_CONFORMANCE_COMMAND").ok(),
    };
    let report = run_suite(&suite, &config);

    baseline.stop();
    candidate.stop();
    Ok(report)
}
