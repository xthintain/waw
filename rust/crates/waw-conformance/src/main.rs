//! Command-line entry point.
//!
//! ```text
//! waw-conformance --self-test [--report PATH]
//! waw-conformance --baseline URL --candidate URL --suite PATH [--report PATH]
//!                 [--timeout-ms N] [--gate-command CMD]
//! ```
//!
//! Exit codes: 0 all cases passed, 1 at least one case failed or errored,
//! 2 configuration / usage error.

use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use waw_conformance::error::Error;
use waw_conformance::harness::{run_suite, HarnessConfig};
use waw_conformance::http::BaseUrl;
use waw_conformance::report::{now_unix_ms, Report};
use waw_conformance::self_test;
use waw_conformance::suite::Suite;

const USAGE: &str = "\
Usage:
  waw-conformance --self-test [--report PATH]
  waw-conformance --baseline URL --candidate URL --suite PATH
                  [--report PATH] [--timeout-ms N] [--gate-command CMD]

Options:
  --report PATH       Where to write the JSON report. Defaults to
                      target/conformance/<mode>-report.json.
  --timeout-ms N      Default per-request timeout (suite cases may override).
  --gate-command CMD  Record the exact invoking gate command in the report.
  --help              Print this text.
";

enum Mode {
    SelfTest,
    Run {
        baseline: String,
        candidate: String,
        suite: String,
        timeout_ms: u64,
        gate_command: Option<String>,
    },
    Help,
}

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().collect();
    match parse_args(&argv) {
        Ok(Mode::Help) => {
            print!("{USAGE}");
            ExitCode::SUCCESS
        }
        Ok(Mode::SelfTest) => finish_self_test(report_path(&argv, "self-test")),
        Ok(Mode::Run {
            baseline,
            candidate,
            suite,
            timeout_ms,
            gate_command,
        }) => finish_run(
            &argv,
            &baseline,
            &candidate,
            &suite,
            timeout_ms,
            gate_command,
            report_path(&argv, "run"),
        ),
        Err(error) => {
            eprintln!("{error}");
            eprint!("{USAGE}");
            ExitCode::from(2)
        }
    }
}

fn finish_self_test(report_path: PathBuf) -> ExitCode {
    let report = match self_test::run_self_test() {
        Ok(report) => report,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    finish(&report, &report_path)
}

#[allow(clippy::too_many_arguments)]
fn finish_run(
    argv: &[String],
    baseline: &str,
    candidate: &str,
    suite_path: &str,
    timeout_ms: u64,
    gate_command: Option<String>,
    report_path: PathBuf,
) -> ExitCode {
    let suite = match Suite::load(std::path::Path::new(suite_path)) {
        Ok(suite) => suite,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    let (baseline, candidate) = match (BaseUrl::parse(baseline), BaseUrl::parse(candidate)) {
        (Ok(baseline), Ok(candidate)) => (baseline, candidate),
        (Err(error), _) | (_, Err(error)) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    let config = HarnessConfig {
        baseline,
        candidate,
        timeout: Duration::from_millis(timeout_ms),
        mode: "run".to_owned(),
        argv: argv.to_vec(),
        cwd: std::env::current_dir()
            .map(|path| path.display().to_string())
            .unwrap_or_default(),
        gate_command: gate_command.or_else(|| std::env::var("WAW_CONFORMANCE_COMMAND").ok()),
    };
    let report = run_suite(&suite, &config);
    finish(&report, &report_path)
}

fn finish(report: &Report, report_path: &std::path::Path) -> ExitCode {
    if let Err(error) = report.write_to(report_path) {
        eprintln!("{error}");
        return ExitCode::from(2);
    }
    let summary = report.summary();
    println!(
        "waw-conformance: {} case(s): {} passed, {} failed, {} errors ({})",
        summary.cases,
        summary.passed,
        summary.failed,
        summary.errors,
        now_unix_ms()
    );
    println!("report: {}", report_path.display());
    if summary.ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

fn report_path(argv: &[String], mode: &str) -> PathBuf {
    for (index, arg) in argv.iter().enumerate() {
        if arg == "--report" {
            if let Some(value) = argv.get(index + 1) {
                return PathBuf::from(value);
            }
        }
        if let Some(value) = arg.strip_prefix("--report=") {
            return PathBuf::from(value);
        }
    }
    PathBuf::from("target")
        .join("conformance")
        .join(format!("{mode}-report.json"))
}

fn parse_args(argv: &[String]) -> Result<Mode, Error> {
    let mut self_test = false;
    let mut baseline = None;
    let mut candidate = None;
    let mut suite = None;
    let mut timeout_ms = 5000u64;
    let mut gate_command = None;
    let mut index = 1;
    while index < argv.len() {
        let arg = &argv[index];
        let mut take_value = |name: &str| -> Result<String, Error> {
            index += 1;
            argv.get(index)
                .cloned()
                .ok_or_else(|| Error::config(format!("{name} requires a value")))
        };
        match arg.as_str() {
            "--help" | "-h" => return Ok(Mode::Help),
            "--self-test" => self_test = true,
            "--report" => {
                let _ = take_value("--report")?;
            }
            "--baseline" => baseline = Some(take_value("--baseline")?),
            "--candidate" => candidate = Some(take_value("--candidate")?),
            "--suite" => suite = Some(take_value("--suite")?),
            "--gate-command" => gate_command = Some(take_value("--gate-command")?),
            "--timeout-ms" => {
                let value = take_value("--timeout-ms")?;
                timeout_ms = value
                    .parse::<u64>()
                    .map_err(|_| Error::config("--timeout-ms must be an integer"))?;
            }
            other if other.starts_with("--report=") => {}
            other => {
                return Err(Error::config(format!("unknown argument: {other}")));
            }
        }
        index += 1;
    }

    if self_test {
        if baseline.is_some() || candidate.is_some() || suite.is_some() {
            return Err(Error::config(
                "--self-test does not take --baseline/--candidate/--suite",
            ));
        }
        return Ok(Mode::SelfTest);
    }
    match (baseline, candidate, suite) {
        (Some(baseline), Some(candidate), Some(suite)) => Ok(Mode::Run {
            baseline,
            candidate,
            suite,
            timeout_ms,
            gate_command,
        }),
        _ => Err(Error::config(
            "either --self-test or all of --baseline/--candidate/--suite are required",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn parses_self_test_and_rejects_mixed_modes() {
        assert!(matches!(
            parse_args(&args(&["waw-conformance", "--self-test"])),
            Ok(Mode::SelfTest)
        ));
        assert!(parse_args(&args(&[
            "waw-conformance",
            "--self-test",
            "--suite",
            "x.json"
        ]))
        .is_err());
    }

    #[test]
    fn parses_a_run_and_report_path() {
        let parsed = parse_args(&args(&[
            "waw-conformance",
            "--baseline",
            "http://127.0.0.1:1",
            "--candidate",
            "http://127.0.0.1:2",
            "--suite",
            "suite.json",
            "--report",
            "/tmp/report.json",
            "--timeout-ms",
            "1234",
        ]))
        .unwrap();
        match parsed {
            Mode::Run {
                baseline,
                candidate,
                suite,
                timeout_ms,
                ..
            } => {
                assert_eq!(baseline, "http://127.0.0.1:1");
                assert_eq!(candidate, "http://127.0.0.1:2");
                assert_eq!(suite, "suite.json");
                assert_eq!(timeout_ms, 1234);
            }
            _ => panic!("expected run mode"),
        }
        assert_eq!(
            report_path(
                &args(&["waw-conformance", "--report", "/tmp/x.json"]),
                "run"
            ),
            PathBuf::from("/tmp/x.json")
        );
    }
}
