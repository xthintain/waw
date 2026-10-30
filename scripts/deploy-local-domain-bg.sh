#!/usr/bin/env bash
# 后台启动 deploy-local-domain.sh：可靠落盘日志/PID，不依赖当前对话进程存活。
# 约定（与 CLAUDE.md 一致）：
#   日志：/tmp/waw-deploy/deploy-run.log
#   PID ：/tmp/waw-deploy/deploy.pid
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY_DIR=/tmp/waw-deploy
LOG="$DEPLOY_DIR/deploy-run.log"
PIDF="$DEPLOY_DIR/deploy.pid"
UNIT=waw-deploy-once
NODE_BIN="${NODE_BIN:-$(command -v node || echo /usr/bin/node)}"
NODE_DIR="$(dirname "$NODE_BIN")"
PNPM_DIR="$(dirname "$(command -v pnpm 2>/dev/null || echo /usr/local/bin/pnpm)")"

mkdir -p "$DEPLOY_DIR"

if [[ -f "$PIDF" ]]; then
  old="$(cat "$PIDF" 2>/dev/null || true)"
  if [[ -n "${old}" ]] && kill -0 "$old" 2>/dev/null; then
    echo "[deploy-bg] already running pid=$old log=$LOG" >&2
    exit 1
  fi
fi

# 清掉上次 transient 单元残留，避免同名冲突
systemctl --user reset-failed "$UNIT.service" 2>/dev/null || true
systemctl --user stop "$UNIT.service" 2>/dev/null || true

: >"$LOG"
{
  echo "[deploy-bg] $(date -Iseconds) start"
  echo "[deploy-bg] ROOT=$ROOT"
} >>"$LOG"

if command -v systemd-run >/dev/null 2>&1; then
  # 输出直接 append 到约定日志；PATH 带上 nvm node，避免 unit 里找不到 pnpm
  systemd-run --user \
    --unit="$UNIT" \
    --collect \
    --working-directory="$ROOT" \
    --property="StandardOutput=append:${LOG}" \
    --property="StandardError=append:${LOG}" \
    --setenv="PATH=${NODE_DIR}:${PNPM_DIR}:${ROOT}/node_modules/.bin:/usr/local/bin:/usr/bin:/bin" \
    --setenv="NODE_BIN=${NODE_BIN}" \
    --setenv="HOME=${HOME}" \
    --setenv="XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" \
    /bin/bash "$ROOT/scripts/deploy-local-domain.sh" >/dev/null

  # MainPID 写入约定 pid 文件，便于轮询
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if systemctl --user show -p MainPID --value "$UNIT.service" 2>/dev/null | grep -qE '^[1-9]'; then
      break
    fi
    sleep 0.2
  done
  main_pid="$(systemctl --user show -p MainPID --value "$UNIT.service" 2>/dev/null || true)"
  if [[ -n "${main_pid}" && "${main_pid}" != 0 ]]; then
    echo "$main_pid" >"$PIDF"
  else
    echo 0 >"$PIDF"
  fi
  echo "[deploy-bg] via systemd-run unit=$UNIT.service pid=${main_pid:-?} log=$LOG"
  echo "[deploy-bg] follow: tail -f $LOG"
  exit 0
fi

# 无 systemd-run 时退回 nohup（仍写 pid/log）
nohup stdbuf -oL -eL /bin/bash "$ROOT/scripts/deploy-local-domain.sh" >>"$LOG" 2>&1 &
echo $! >"$PIDF"
echo "[deploy-bg] via nohup pid=$! log=$LOG"
echo "[deploy-bg] follow: tail -f $LOG"
