#!/usr/bin/env bash
# 在 minikube 上起一个预装 waw-remote-agent 的 Pod，出站 dial 本机 agent-service，冒烟验在线。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NS=waw-smoke
AGENT_ID="${WAW_SMOKE_AGENT_ID:-smoke-pod-1}"
IMAGE=waw-remote-agent:smoke
AUTH_URL="${WAW_AUTH_URL:-http://127.0.0.1:3002}"
AGENT_URL="${WAW_AGENT_URL:-http://127.0.0.1:3001}"
EMAIL="${WAW_SMOKE_EMAIL:-demo@example.com}"
PASSWORD="${WAW_SMOKE_PASSWORD:-Demo1234}"
SHARED_TOKEN="${REMOTE_AGENT_SHARED_TOKEN:-}"
DIAL_WS="${WAW_DIAL_WS:-ws://host.minikube.internal:3001/remote-agent}"
TIMEOUT_SEC="${WAW_SMOKE_TIMEOUT_SEC:-90}"

cd "$ROOT"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1" >&2; exit 1; }; }
need docker
need kubectl
need minikube
need curl
need python3

echo "==> ensure linux amd64 remote-agent binary"
bash native/waw-remote-agent/build.sh
test -x native/waw-remote-agent/dist/waw-remote-agent-linux-amd64

echo "==> probe agent-service"
curl -sf -o /dev/null "$AGENT_URL/health" 2>/dev/null || curl -sf -o /dev/null -w '' "$AGENT_URL/" >/dev/null 2>&1 || true
# health may 404; JWT probe below is authoritative

echo "==> start minikube (if needed)"
if ! minikube status >/dev/null 2>&1; then
  minikube start --driver=docker
fi
# refresh kubectl context
minikube update-context >/dev/null 2>&1 || true

echo "==> build + load image into minikube"
docker build -f infra/k8s/remote-agent-smoke/Dockerfile -t "$IMAGE" .
minikube image load "$IMAGE"

issue_token() {
  if [[ -n "$SHARED_TOKEN" ]]; then
    echo "$SHARED_TOKEN"
    return
  fi
  local jwt enrollment
  jwt="$(curl -sf -X POST "$AUTH_URL/auth/local/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
    | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d["accessToken"])')"
  enrollment="$(curl -sf -X POST "$AGENT_URL/remote-agents/tokens" \
    -H "Authorization: Bearer $jwt" \
    -H 'Content-Type: application/json' \
    -d "{\"agentId\":\"$AGENT_ID\",\"ttlSec\":3600}")"
  python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])' <<<"$enrollment"
}

echo "==> issue / resolve dial token"
TOKEN="$(issue_token)"
test -n "$TOKEN"

echo "==> apply namespace + secret + pod (dial=$DIAL_WS agentId=$AGENT_ID)"
kubectl get ns "$NS" >/dev/null 2>&1 || kubectl create ns "$NS"
kubectl -n "$NS" delete pod waw-remote-agent-smoke --ignore-not-found --wait=true
kubectl -n "$NS" create secret generic remote-agent-smoke \
  --from-literal=token="$TOKEN" \
  --dry-run=client -o yaml | kubectl apply -f -

# patch dial URL into a rendered pod
python3 - "$DIAL_WS" "$AGENT_ID" <<'PY' | kubectl apply -f -
import sys
from pathlib import Path
dial, agent_id = sys.argv[1], sys.argv[2]
text = Path("infra/k8s/remote-agent-smoke/pod.yaml").read_text()
# drop Namespace+Secret (already applied); keep Pod only
parts = text.split("---")
pod = None
for p in parts:
    if "kind: Pod" in p:
        pod = p
        break
if not pod:
    raise SystemExit("pod not found in yaml")
pod = pod.replace("ws://host.minikube.internal:3001/remote-agent", dial)
pod = pod.replace("smoke-pod-1", agent_id)
# strip leading Namespace/Secret docs already handled
print("---\n" + pod.strip() + "\n")
PY

echo "==> wait for pod Running"
kubectl -n "$NS" wait --for=condition=Ready pod/waw-remote-agent-smoke --timeout=60s || {
  kubectl -n "$NS" describe pod waw-remote-agent-smoke || true
  kubectl -n "$NS" logs waw-remote-agent-smoke || true
  exit 1
}

jwt_for_poll() {
  curl -sf -X POST "$AUTH_URL/auth/local/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
    | python3 -c 'import sys,json; print(json.load(sys.stdin)["accessToken"])'
}

echo "==> poll /remote-agents/online for $AGENT_ID (timeout ${TIMEOUT_SEC}s)"
JWT="$(jwt_for_poll)"
deadline=$((SECONDS + TIMEOUT_SEC))
ok=0
while (( SECONDS < deadline )); do
  body="$(curl -sf -H "Authorization: Bearer $JWT" "$AGENT_URL/remote-agents/online" || true)"
  if python3 -c 'import sys,json; agents=json.load(sys.stdin).get("agents") or []; sys.exit(0 if any(a.get("agentId")==sys.argv[1] for a in agents) else 1)' "$AGENT_ID" <<<"$body" 2>/dev/null; then
    echo "$body" | python3 -m json.tool
    ok=1
    break
  fi
  sleep 2
done

if [[ "$ok" != 1 ]]; then
  echo "smoke FAILED: agent $AGENT_ID not online" >&2
  echo "last online: $body" >&2
  kubectl -n "$NS" logs waw-remote-agent-smoke --tail=80 || true
  exit 1
fi

echo "==> smoke OK: $AGENT_ID connected via $DIAL_WS"
echo "    kubectl -n $NS logs -f waw-remote-agent-smoke"
echo "    Settings → Remote targets → auth.kind=agentWs, agentId=$AGENT_ID"
