#!/usr/bin/env bash
# Conformance harness gate (T012).
#
# `--self-test` is the Batch 1 gate: package tests (including the negative
# drift check) followed by a full self-test run that writes a JSON report with
# exact commands, base URLs, and schema versions. No live Node/Rust service or
# credential is required.
#
# Usage:
#   bash scripts/rust-conformance/run.sh --self-test [--report PATH]
#   bash scripts/rust-conformance/run.sh --run --baseline URL --candidate URL \
#        --suite PATH [--report PATH] [--timeout-ms N]
#
# Keep CARGO_BUILD_JOBS at 1 on this host (~5 GiB available) to avoid OOM.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUST_DIR="$ROOT/rust"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"

usage() {
  sed -n '4,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

if [ ! -f "$RUST_DIR/Cargo.toml" ]; then
  echo "rust-conformance: $RUST_DIR/Cargo.toml not found" >&2
  exit 1
fi

command="${1:-}"
shift || true

case "$command" in
  --self-test)
    report="${WAW_CONFORMANCE_REPORT:-$RUST_DIR/target/conformance/self-test-report.json}"
    while [ $# -gt 0 ]; do
      case "$1" in
        --report)
          [ $# -ge 2 ] || { echo "rust-conformance: --report requires a path" >&2; exit 2; }
          report="$2"
          shift 2
          ;;
        *)
          echo "rust-conformance: unknown --self-test argument: $1" >&2
          exit 2
          ;;
      esac
    done
    export WAW_CONFORMANCE_COMMAND="${WAW_CONFORMANCE_COMMAND:-bash scripts/rust-conformance/run.sh --self-test}"

    echo "==> cargo test -p waw-conformance (CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS)"
    (
      cd "$RUST_DIR"
      cargo test -p waw-conformance
    )

    echo "==> cargo run -p waw-conformance -- --self-test"
    (
      cd "$RUST_DIR"
      cargo run --quiet -p waw-conformance -- --self-test --report "$report"
    )

    echo "conformance report: $report"
    ;;

  --run)
    baseline=""
    candidate=""
    suite=""
    report="$RUST_DIR/target/conformance/run-report.json"
    timeout_ms=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --baseline)
          [ $# -ge 2 ] || { echo "rust-conformance: --baseline requires a URL" >&2; exit 2; }
          baseline="$2"
          shift 2
          ;;
        --candidate)
          [ $# -ge 2 ] || { echo "rust-conformance: --candidate requires a URL" >&2; exit 2; }
          candidate="$2"
          shift 2
          ;;
        --suite)
          [ $# -ge 2 ] || { echo "rust-conformance: --suite requires a path" >&2; exit 2; }
          suite="$2"
          shift 2
          ;;
        --report)
          [ $# -ge 2 ] || { echo "rust-conformance: --report requires a path" >&2; exit 2; }
          report="$2"
          shift 2
          ;;
        --timeout-ms)
          [ $# -ge 2 ] || { echo "rust-conformance: --timeout-ms requires a number" >&2; exit 2; }
          timeout_ms="$2"
          shift 2
          ;;
        *)
          echo "rust-conformance: unknown --run argument: $1" >&2
          exit 2
          ;;
      esac
    done
    if [ -z "$baseline" ] || [ -z "$candidate" ] || [ -z "$suite" ]; then
      echo "rust-conformance: --run requires --baseline, --candidate, and --suite" >&2
      exit 2
    fi

    args=(--baseline "$baseline" --candidate "$candidate" --suite "$suite" --report "$report")
    if [ -n "$timeout_ms" ]; then
      args+=(--timeout-ms "$timeout_ms")
    fi
    echo "==> waw-conformance run"
    (
      cd "$RUST_DIR"
      cargo run --quiet -p waw-conformance -- "${args[@]}"
    )
    echo "conformance report: $report"
    ;;

  --help|-h|"")
    usage
    ;;

  *)
    echo "rust-conformance: unknown command: $command" >&2
    usage >&2
    exit 2
    ;;
esac
