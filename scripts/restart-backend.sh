#!/usr/bin/env bash
# 重启后端并锁定端口：gateway=3000 agent=3001 auth=3002
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
LOGDIR=/tmp/waw-logs
mkdir -p "$LOGDIR"

echo "[restart-backend] freeing 3000/3001/3002..."
fuser -k 3000/tcp 3001/tcp 3002/tcp 2>/dev/null || true
sleep 1

echo "[restart-backend] building..."
pnpm --filter @waw/shared-types build
pnpm --filter @waw/llm-compat build
pnpm --filter @waw/auth-service prisma:generate
pnpm --filter @waw/agent-service prisma:generate
pnpm --filter @waw/auth-service build
pnpm --filter @waw/agent-service build
pnpm --filter @waw/gateway build

# 用 setsid 脱离终端会话，避免父 shell 退出时带走子进程
start_one() {
  local name="$1" port="$2" dir="$3"
  local pidfile="$LOGDIR/${name}.pid"
  local logfile="$LOGDIR/${name}.log"
  setsid bash -c "
    cd \"$dir\"
    set -a
    # shellcheck disable=SC1091
    source \"$ROOT/.env\"
    [ -f .env ] && source .env
    set +a
    export PORT=\"$port\"
    export AGENT_SERVICE_URL=http://127.0.0.1:3001
    export AUTH_SERVICE_URL=http://127.0.0.1:3002
    export WEB_DIST=\"$ROOT/web/dist\"
    exec node --enable-source-maps dist/main.js
  " >"$logfile" 2>&1 &
  local pid=$!
  echo "$pid" >"$pidfile"
  echo "[restart-backend] started $name pid=$pid port=$port"
}

start_one auth 3002 "$ROOT/services/auth-service"
start_one agent 3001 "$ROOT/services/agent-service"
start_one gateway 3000 "$ROOT/services/gateway"

sleep 6
ok=1
for url in http://127.0.0.1:3002/health http://127.0.0.1:3001/health http://127.0.0.1:3000/health; do
  if curl -fsS -m 2 "$url" >/dev/null; then
    echo "[restart-backend] ok $url"
  else
    echo "[restart-backend] FAIL $url" >&2
    ok=0
  fi
done
if [[ "$ok" != 1 ]]; then
  echo "[restart-backend] see $LOGDIR/*.log" >&2
  exit 1
fi
echo "[restart-backend] locked ports: gateway=3000 agent=3001 auth=3002"
ss -ltn | rg '3000|3001|3002' || true
