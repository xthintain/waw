#!/usr/bin/env bash
# Workspace-wide Rust convergence gate for the WAW backend rewrite.
#
# Audit-wave only: runs fmt, clippy, and the full test suite. Task waves use
# package-scoped checks instead (docx/TASKS.md, "并行与文件冲突规则" 6-7).
# Keep CARGO_BUILD_JOBS at 1 on this host (~5 GiB available) to avoid OOM.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUST_DIR="$ROOT/rust"

if [ ! -f "$RUST_DIR/Cargo.toml" ]; then
  echo "check-rust: $RUST_DIR/Cargo.toml not found" >&2
  exit 1
fi

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"

cd "$RUST_DIR"

echo "==> cargo fmt --all --check"
cargo fmt --all --check

echo "==> cargo clippy --workspace --all-targets -- -D warnings"
cargo clippy --workspace --all-targets -- -D warnings

echo "==> cargo test --workspace"
cargo test --workspace
