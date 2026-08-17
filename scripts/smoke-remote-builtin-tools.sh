#!/usr/bin/env bash
# 远程会话下用 DeepSeek 官方模型冒烟：执行面工具 + 工具创建/加载/插件机制（跳过 browser）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

AUTH_URL="${WAW_AUTH_URL:-http://127.0.0.1:3002}"
AGENT_HTTP="${WAW_AGENT_URL:-http://127.0.0.1:3001}"
GW="${WAW_GATEWAY_URL:-http://127.0.0.1:3000}"
EMAIL="${WAW_SMOKE_EMAIL:-demo@example.com}"
PASSWORD="${WAW_SMOKE_PASSWORD:-Demo1234}"
DEEPSEEK_MODEL_ID="${WAW_DEEPSEEK_MODEL_ID:-6b31c501-7acc-45cc-9eea-55223bf6c1eb}"
AGENT_ID="${WAW_SMOKE_AGENT_ID:-smoke-pod-1}"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1" >&2; exit 1; }; }
need curl
need python3

TOKEN="$(curl -sf -X POST "$AUTH_URL/auth/local/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["accessToken"])')"

auth() { curl -sf -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' "$@"; }

echo "==> activate DeepSeek official model"
auth -X POST "$GW/api/llm-hub/models/${DEEPSEEK_MODEL_ID}/activate" -d '{}' >/dev/null

echo "==> ensure remote agent online"
ONLINE="$(auth "$GW/api/remote-agents/online")"
python3 -c 'import sys,json; agents=json.load(sys.stdin).get("agents") or []; assert any(a.get("agentId")==sys.argv[1] for a in agents), agents' "$AGENT_ID" <<<"$ONLINE"

RT="$(auth "$GW/api/remote-targets" | python3 -c '
import sys,json
ts=json.load(sys.stdin)
aid=sys.argv[1]
for t in ts:
  if t.get("auth",{}).get("agentId")==aid:
    print(t["id"]); break
' "$AGENT_ID")"
if [[ -z "$RT" ]]; then
  RT="$(auth -X POST "$GW/api/remote-targets" -d "{\"name\":\"smoke-pod-1\",\"remoteWorkspaceRoot\":\"/workspace\",\"auth\":{\"kind\":\"agentWs\",\"agentId\":\"$AGENT_ID\"}}" | python3 -c 'import sys,json; print(json.load(sys.stdin)["id"])')"
fi

auth -X POST "$GW/api/remote-targets/$RT/test" -d '{}' | python3 -c 'import sys,json; d=json.load(sys.stdin); assert d.get("ok"), d; print("ping", d)'

SID="$(auth -X POST "$GW/api/sessions" -d '{"title":"builtin-remote-parity"}' | python3 -c 'import sys,json; print(json.load(sys.stdin)["id"])')"
auth -X PATCH "$GW/api/sessions/$SID" \
  -d "{\"remoteTargetId\":\"$RT\",\"activeModelId\":\"$DEEPSEEK_MODEL_ID\",\"reasoningEffort\":\"off\"}" >/dev/null

echo "==> WS runs SID=$SID RT=$RT model=$DEEPSEEK_MODEL_ID"
export TOKEN SID DEEPSEEK_MODEL_ID
python3 <<'PY'
import json, os, time, sys
from websocket import create_connection

TOKEN = os.environ["TOKEN"]
SID = os.environ["SID"]
MODEL = os.environ["DEEPSEEK_MODEL_ID"]

PROMPTS = [
  (
    "basics",
    "依次调用（禁止 browser_*）：echo、calculator（1+2）、current_time、http_fetch（GET https://example.com 仅取 status 思路即可）。"
    "全部成功后简短中文总结。不要提问。",
  ),
  (
    "exec-fs",
    "在远程工作区依次：shell_exec 执行 hostname；write_file 写 /workspace/parity.txt 内容 waw-parity；"
    "read_file 读回；stat_path 该文件。确认结果含 remoteTargetId 或远端 hostname。禁止 browser。",
  ),
  (
    "register-lifecycle",
    "1) register_tool 创建工具 parity_echo：commandTemplate 为 echo REMOTE-{{msg}}；"
    "2) 立刻 function-call parity_echo，msg=OK；"
    "3) list_run_tools；4) disable_tools 禁用 parity_echo；5) enable_tools 再启用。"
    "禁止 browser。用中文总结每步是否成功。",
  ),
  (
    "plugin-load",
    "不要用 browser。依次：list_plugins；search_tools 搜 memory 或 graph；"
    "若找到扩展工具名则 load_tools 加载其中一个；search_plugins 随便搜 plugin。"
    "不要 install/uninstall 破坏性操作。总结控制面工具是否可用。",
  ),
]

def run_once(label, prompt, timeout=180):
    url = f"ws://127.0.0.1:3001/agent?token={TOKEN}"
    ws = create_connection(url, timeout=30)
    tools = []
    texts = []
    errors = []
    done = False
    deadline = time.time() + timeout

    def send(msg):
        ws.send(json.dumps({"event": "agent", "data": msg}))

    send({
        "type": "run",
        "agentId": "default",
        "input": prompt,
        "sessionId": SID,
        "modelId": MODEL,
        "reasoningEffort": "off",
    })
    while time.time() < deadline and not done:
        ws.settimeout(max(1.0, min(30.0, deadline - time.time())))
        try:
            raw = ws.recv()
        except Exception as e:
            errors.append(str(e))
            break
        ev = json.loads(raw)
        if isinstance(ev, dict) and "data" in ev and "event" in ev:
            ev = ev["data"]
        et = ev.get("type")
        if et == "token":
            texts.append(ev.get("text") or "")
        elif et == "tool_call":
            tools.append(ev.get("tool"))
            print(f"  [{label}] TOOL", ev.get("tool"))
        elif et == "human_in_the_loop":
            send({"type": "hitl_response", "callId": ev.get("callId"), "response": "approve"})
        elif et == "error":
            errors.append(ev.get("message") or "error")
            done = True
        elif et == "done":
            done = True
    ws.close()
    print(f"  [{label}] tools={tools}")
    if errors:
        print(f"  [{label}] ERRORS", errors)
    if texts:
        print(f"  [{label}] text:", "".join(texts)[-500:].replace("\n", " "))
    return {"label": label, "tools": tools, "errors": errors, "done": done, "text": "".join(texts)}

results = []
for label, prompt in PROMPTS:
    print(f"==> run {label}")
    results.append(run_once(label, prompt))

# expectations (soft hard-fail on critical gaps)
fail = []
by = {r["label"]: r for r in results}
if "shell_exec" not in by["exec-fs"]["tools"]:
    fail.append("missing shell_exec")
for name in ("write_file", "read_file", "stat_path"):
    if name not in by["exec-fs"]["tools"]:
        fail.append(f"missing {name}")
if "register_tool" not in by["register-lifecycle"]["tools"]:
    fail.append("missing register_tool")
if "parity_echo" not in by["register-lifecycle"]["tools"]:
    fail.append("missing dynamic parity_echo call")
if "list_plugins" not in by["plugin-load"]["tools"] and "search_tools" not in by["plugin-load"]["tools"]:
    fail.append("missing plugin/search_tools")
# no browser
for r in results:
    if any(t and str(t).startswith("browser") for t in r["tools"]):
        fail.append(f"{r['label']} used browser")
    if r["errors"]:
        fail.append(f"{r['label']} errors: {r['errors']}")

out = "/tmp/builtin-remote-parity.json"
json.dump(results, open(out, "w"), ensure_ascii=False, indent=2)
print("wrote", out)
if fail:
    print("FAIL:", fail)
    sys.exit(1)
print("OK: remote tool parity smoke passed")
PY
