#!/usr/bin/env bash
# 生产构建 + systemd user 服务。入口：http://127.0.0.1:3000/（gateway 静态 + /api + /agent）
# 详见 docs/deploy-local.md
#
# 后台部署请用：bash scripts/deploy-local-domain-bg.sh
# （写 /tmp/waw-deploy/deploy-run.log + deploy.pid，避免对话进程退出带走构建）
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="${NODE_BIN:-$(command -v node || echo /usr/bin/node)}"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
LOGDIR=/tmp/waw-logs

cd "$ROOT"
mkdir -p "$LOGDIR" "$UNIT_DIR"

# 保证 pnpm/node 在 PATH（systemd-run / 无登录 shell 时尤其需要）
NODE_DIR="$(dirname "$NODE_BIN")"
PNPM_DIR="$(dirname "$(command -v pnpm 2>/dev/null || echo /usr/local/bin/pnpm)")"
export PATH="${NODE_DIR}:${ROOT}/node_modules/.bin:${PATH:-/usr/bin:/bin}"

if [[ ! -x "$NODE_BIN" ]]; then
  echo "node not found: $NODE_BIN" >&2
  exit 1
fi

# —— 1) 先构建（旧服务继续对外，缩短不可用窗口）——
echo "[deploy] build backend + packages..."
pnpm --filter @waw/shared-types build
pnpm --filter @waw/llm-compat build
pnpm --filter @waw/logger build
if command -v go >/dev/null 2>&1 || [[ -x /usr/local/go/bin/go ]]; then
  echo "[deploy] build waw-remote-agent (Go)..."
  PATH="/usr/local/go/bin:$PATH" bash "$ROOT/native/waw-remote-agent/build.sh"
  echo "[deploy] build bdy-core (Go)..."
  PATH="/usr/local/go/bin:$PATH" bash "$ROOT/native/bdy-core/build.sh"
else
  echo "[deploy] skip Go remote agent + bdy-core (go not found)"
fi
pnpm --filter @waw/auth-service prisma:generate
pnpm --filter @waw/agent-service prisma:generate
pnpm --filter @waw/auth-service build
pnpm --filter @waw/agent-service build
pnpm --filter @waw/gateway build

echo "[deploy] build web (production, no localhost WS / no .env.local)..."
# .env.local 含开发用 VITE_SKIP_LOGIN，生产构建时临时挪开
LOCAL_BAK=""
if [[ -f "$ROOT/web/.env.local" ]]; then
  LOCAL_BAK="$ROOT/web/.env.local._deploy_bak"
  mv "$ROOT/web/.env.local" "$LOCAL_BAK"
fi
cleanup_local_env() {
  if [[ -n "${LOCAL_BAK}" && -f "${LOCAL_BAK}" ]]; then
    mv "${LOCAL_BAK}" "$ROOT/web/.env.local"
  fi
}
trap cleanup_local_env EXIT
pnpm --filter @waw/web build
cleanup_local_env
trap - EXIT
LOCAL_BAK=""

echo "[deploy] install user systemd units..."
cp -f "$ROOT/infra/systemd/waw-postgres.service" "$UNIT_DIR/"
cp -f "$ROOT/infra/systemd/waw-gateway.service" "$UNIT_DIR/"
cp -f "$ROOT/infra/systemd/waw-auth-service.service" "$UNIT_DIR/"
cp -f "$ROOT/infra/systemd/waw-agent-service.service" "$UNIT_DIR/"
cp -f "$ROOT/infra/systemd/waw.target" "$UNIT_DIR/"
# 校正 ExecStart 中的 node / tsx 路径（若本机 nvm 版本不同）
TSX_CLI="$ROOT/node_modules/tsx/dist/cli.mjs"
if [[ ! -f "$TSX_CLI" ]]; then
  TSX_CLI="$ROOT/packages/dev-runtime/node_modules/tsx/dist/cli.mjs"
fi
if [[ ! -f "$TSX_CLI" ]]; then
  echo "[deploy] tsx not found (need pnpm install); cannot start waw-postgres" >&2
  exit 1
fi
for u in waw-postgres.service waw-gateway.service waw-auth-service.service waw-agent-service.service; do
  # 仓库搬过家：模板里的绝对路径按当前 ROOT 校正，否则 WorkingDirectory 指向
  # 一个不存在的目录，unit 直接 CHDIR 失败。仓库根从模板自身推导
  # （每个 unit 都有 EnvironmentFile=-<repoRoot>/.env），不写死任何历史检出路径，
  # 这样以后再搬家也不用改脚本。
  TEMPLATE_ROOT=""
  while IFS= read -r unit_line; do
    # Windows 检出（autocrlf）下模板是 CRLF，去掉行尾 \r 才能匹配
    unit_line="${unit_line%$'\r'}"
    case "$unit_line" in
      EnvironmentFile=-*/.env)
        TEMPLATE_ROOT="${unit_line#EnvironmentFile=-}"
        TEMPLATE_ROOT="${TEMPLATE_ROOT%/.env}"
        break
        ;;
    esac
  done <"$UNIT_DIR/$u"
  if [[ -z "$TEMPLATE_ROOT" ]]; then
    echo "[deploy] cannot derive repo root from $u (no EnvironmentFile=-<root>/.env)" >&2
    exit 1
  fi
  sed -i "s|$TEMPLATE_ROOT|$ROOT|g" "$UNIT_DIR/$u"
  sed -i "s|/home/xthintain/.nvm/versions/node/[^/]*/bin/node|${NODE_BIN}|g" "$UNIT_DIR/$u"
  # 模板里的 PATH 写死了 nvm 目录；换成 node 所在目录 + pnpm 实际安装目录，
  # 否则 db-serve 里 `spawn pnpm` 找不到（pnpm 装在 ~/.npm-global/bin）。
  sed -i "s|^Environment=PATH=.*|Environment=PATH=${NODE_DIR}:${PNPM_DIR}:/usr/local/bin:/usr/bin:/bin|" "$UNIT_DIR/$u"
done
# waw-postgres: 固定用本仓库 tsx cli
sed -i "s|ExecStart=.*db-serve|ExecStart=${NODE_BIN} ${TSX_CLI} ${ROOT}/packages/dev-runtime/src/cli.ts db-serve|" "$UNIT_DIR/waw-postgres.service"
systemctl --user daemon-reload
systemctl --user enable waw-postgres.service waw-gateway.service waw-auth-service.service waw-agent-service.service waw.target

# —— 2) 构建完成后再切流：停散落进程 + 重启 systemd 单元 ——
echo "[deploy] cutover: free ports + restart services..."
fuser -k 3000/tcp 3002/tcp 2>/dev/null || true
systemctl --user stop waw-agent-service.service 2>/dev/null || true
fuser -k 3001/tcp 2>/dev/null || true
# 开发 Vite 仅本机，与域名入口无关；可选停掉避免混淆
fuser -k 5173/tcp 2>/dev/null || true
sleep 1

echo "[deploy] ensure database (waw-postgres)..."
rm -f "$ROOT/.waw/postgres-runtime.json"
systemctl --user restart waw-postgres.service
pg_ok=0
for i in $(seq 1 90); do
  # 本次启动写出就绪文件后再认成功（避免沿用旧状态）
  if [[ -f "$ROOT/.waw/postgres-runtime.json" ]] \
    && systemctl --user is-active --quiet waw-postgres.service; then
    pg_ok=1
    break
  fi
  if ! systemctl --user is-active --quiet waw-postgres.service \
    && [[ "$(systemctl --user show -p ActiveState --value waw-postgres.service)" != "activating" ]] \
    && [[ "$i" -gt 5 ]]; then
    # 已退出且非 activating：提前失败
    break
  fi
  sleep 1
done
if [[ "$pg_ok" != 1 ]]; then
  echo "[deploy] waw-postgres failed" >&2
  systemctl --user status waw-postgres.service --no-pager || true
  journalctl --user -u waw-postgres.service -n 40 --no-pager || true
  exit 1
fi
echo "[deploy] postgres OK"

systemctl --user restart waw-auth-service.service
systemctl --user restart waw-agent-service.service
systemctl --user restart waw-gateway.service

echo "[deploy] wait health..."
ok=0
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if curl -fsS -m 2 http://127.0.0.1:3000/health >/dev/null \
    && curl -fsS -m 2 http://127.0.0.1:3001/health >/dev/null \
    && curl -fsS -m 2 http://127.0.0.1:3002/health >/dev/null; then
    ok=1
    break
  fi
  sleep 1
done
if [[ "$ok" != 1 ]]; then
  echo "[deploy] backend health FAIL" >&2
  systemctl --user status waw-gateway.service waw-agent-service.service waw-auth-service.service --no-pager || true
  exit 1
fi
echo "[deploy] backend OK"

FRONTEND_URL="http://127.0.0.1:3000"
echo "[deploy] verify ${FRONTEND_URL}/ ..."
sleep 1
curl -fsS -m 5 "${FRONTEND_URL}/health"
echo
curl -fsS -m 5 -o /dev/null -w "index:%{http_code}\n" "${FRONTEND_URL}/"

echo "[deploy] done → ${FRONTEND_URL}/"
echo "  systemctl --user status waw.target"
