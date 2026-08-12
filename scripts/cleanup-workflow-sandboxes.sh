#!/usr/bin/env bash
# 清理本机残留的工作流 systemd slice/keeper 与可选 run 目录。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNS_DIR="${WORKFLOW_RUNS_ROOT:-$ROOT/services/agent-service/data/runs}"

echo "[cleanup-workflow] stopping waw-run units…"
systemctl --user list-units 'waw-run*' --all --no-legend --plain 2>/dev/null \
  | awk '{print $1}' \
  | while read -r unit; do
      [[ -z "$unit" ]] && continue
      systemctl --user stop "$unit" 2>/dev/null || true
      systemctl --user reset-failed "$unit" 2>/dev/null || true
    done

pkill -f 'workflow/worker/worker-main' 2>/dev/null || true

if [[ "${1:-}" == "--runs" ]]; then
  echo "[cleanup-workflow] removing $RUNS_DIR/*"
  find "$RUNS_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null || true
fi

left="$(systemctl --user list-units 'waw-run*' --all --no-legend 2>/dev/null | wc -l | tr -d ' ')"
echo "[cleanup-workflow] remaining waw-run units: $left"
echo "[cleanup-workflow] done"
