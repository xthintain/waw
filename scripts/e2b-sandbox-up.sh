#!/usr/bin/env bash
# e2b_sandbox 内部沙箱拉起脚本（附带交付，供后续实机运行）。
#
# 目标：让 agent-service 的 e2b_sandbox 工具（debug 模式）能连到本地 envd 运行时（默认 49983 端口）。
#
# 说明：envd（E2B belt 沙箱内运行时）与编排基础设施由 E2B 官方独立仓库提供：
#   - infra（自托管编排）：https://github.com/e2b-dev/infra
#   - belt（envd 运行时）： https://github.com/e2b-dev/belt
# 本脚本是**连接侧占位**：它确保 agent-service 侧连接配置正确，并提示如何部署 envd。
# 实机运行需先按上述仓库部署 envd / infra。
#
# 用法：
#   E2B_DEBUG=true bash scripts/e2b-sandbox-up.sh
#   或（若已部署自托管）：
#   E2B_API_URL=http://<host>:3000 E2B_SANDBOX_URL=http://<host>:49983 bash scripts/e2b-sandbox-up.sh
set -euo pipefail

echo "== E2B sandbox 连接配置检查 =="

# 环境变量
E2B_DEBUG="${E2B_DEBUG:-true}"
E2B_API_URL="${E2B_API_URL:-}"
E2B_SANDBOX_URL="${E2B_SANDBOX_URL:-}"

echo "E2B_DEBUG=$E2B_DEBUG"
echo "E2B_API_URL=${E2B_API_URL:-<未设置，默认 localhost:3000>}"
echo "E2B_SANDBOX_URL=${E2B_SANDBOX_URL:-<未设置，默认 localhost:49983>}"

# debug 模式下检查本地 envd 端口是否可连
if [ "$E2B_DEBUG" = "true" ]; then
  PORT="${E2B_SANDBOX_PORT:-49983}"
  echo "-> 检查本地 envd 是否监听 ${PORT} ..."
  if (command -v ss >/dev/null 2>&1 && ss -tln | grep -q ":${PORT} ") || \
     (command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 "${PORT}" >/dev/null 2>&1); then
    echo "   ✓ envd 已在 ${PORT} 监听，e2b_sandbox 可直连。"
  else
    echo "   ✗ envd 未在 ${PORT} 监听。"
    echo
    echo "   请在 agent-service 同机部署 envd 运行时（见 https://github.com/e2b-dev/belt / e2b-dev/infra）。"
    echo "   envd 就绪后重新运行本脚本即可。"
    exit 1
  fi
else
  echo "-> 非 debug 模式：依赖 E2B_API_URL / E2B_SANDBOX_URL 指向自托管 E2B 基础设施。"
fi

echo
echo "== e2b_sandbox 工具（agent-service 内置）即可连接内部沙箱 =="
