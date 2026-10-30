#!/usr/bin/env bash
# 本地 Docker 冒烟：waw-remote-agent 的 RPC、允许根（--root）与按会话 cwd 隔离。
#
# 默认用 host 网络（容器直接访问宿主 127.0.0.1）；本机 docker 允许容器访问
# 172.17.0.1 时可设 SMOKE_NETWORK=bridge 改用桥接，容器身份更干净。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${SMOKE_IMAGE:-debian:bookworm-slim}"
NAME="${SMOKE_NAME:-waw-ra-smoke}"
PORT="${SMOKE_PORT:-5299}"
NETWORK="${SMOKE_NETWORK:-host}"
BIN="$ROOT/native/waw-remote-agent/dist/waw-remote-agent"

bash "$ROOT/native/waw-remote-agent/build.sh" >/dev/null
docker rm -f "$NAME" >/dev/null 2>&1 || true

if [[ "$NETWORK" == "bridge" ]]; then
  BIND="0.0.0.0"
  DIAL="http://host.docker.internal:${PORT}"
  NET_ARGS=(--add-host=host.docker.internal:host-gateway)
else
  BIND="127.0.0.1"
  DIAL="http://127.0.0.1:${PORT}"
  NET_ARGS=(--network host)
fi

SMOKE_BIND="$BIND" SMOKE_PORT="$PORT" \
  pnpm --filter @waw/tui exec tsx "$ROOT/tui/scripts/remote-agent-docker-smoke.ts" &
HARNESS=$!

sleep 2
docker run -d --name "$NAME" "${NET_ARGS[@]}" \
  -e WAW_SMOKE_MARKER=container \
  -v "$BIN:/usr/local/bin/waw-remote-agent:ro" \
  "$IMAGE" \
  sh -c "mkdir -p /data/ws /data/ws2 && exec waw-remote-agent --workspace /data/ws --root /data/ws2 --token smoke-token --agent-id docker-smoke --dial-http ${DIAL}" \
  >/dev/null

status=0
wait "$HARNESS" || status=$?
docker rm -f "$NAME" >/dev/null 2>&1 || true
exit "$status"
