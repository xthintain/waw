#!/usr/bin/env bash
# 构建 bdy-core 到 dist/（stdio JSON-RPC 纯库入口，CGO 关闭，静态链接）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export PATH="${PATH}:/usr/local/go/bin"
mkdir -p "$ROOT/dist"
cd "$ROOT"
: "${GOOS:=linux}"
: "${GOARCH:=amd64}"
export GOOS GOARCH
export CGO_ENABLED=0
go build -trimpath -ldflags='-s -w' -o "dist/bdy-core-${GOOS}-${GOARCH}" ./cmd/bdy-core
cp -f "dist/bdy-core-${GOOS}-${GOARCH}" dist/bdy-core
echo "built $ROOT/dist/bdy-core"
