#!/usr/bin/env bash
# Capture (or check) the frozen Rust wire-contract fixtures.
#
#   bash scripts/contracts/capture.sh            # regenerate JSON fixtures
#   bash scripts/contracts/capture.sh --check    # fail if they are stale
#
# Runs the TUI composition through `tsx` (the TUI package owns that dependency;
# this script is outside the pnpm workspace and must not add one).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TSX="$ROOT/tui/node_modules/.bin/tsx"

if [ ! -x "$TSX" ]; then
  echo "capture: $TSX not found; run 'pnpm install' first" >&2
  exit 1
fi

cd "$ROOT/tui"
exec "$TSX" "$ROOT/scripts/contracts/capture-contracts.mts" "$@"
