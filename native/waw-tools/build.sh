#!/usr/bin/env bash
# Build the Rust tool runtime into dist/. Keep the same shape as bdy-core:
# a single static-ish binary per target plus the unqualified name used by the
# TUI host when the checkout is the source of truth.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/dist"
cd "$ROOT"
cargo build --release
# Replace by rename, not by overwriting: on Linux a running sidecar holds the
# old inode and `cp` onto it fails with ETXTBSY. The temp file also means a
# half-written binary is never the one the host resolves.
TMP="$ROOT/dist/.waw-tools.$$"
cp -f "$ROOT/target/release/waw-tools" "$TMP"
chmod 755 "$TMP"
mv -f "$TMP" "$ROOT/dist/waw-tools"
echo "built $ROOT/dist/waw-tools"
