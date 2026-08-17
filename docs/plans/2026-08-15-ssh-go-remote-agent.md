# SSH Go Remote Agent（产品说明 + 协议）

> 工程计划见 Cursor plan「SSH Go Remote Agent」。本文冻结产品语义与帧协议。

## 产品语义

- **像 VS Code Remote-SSH**：会话可绑定远程目标；`shell_exec` 等工具在远端工作区执行。
- **大脑在本机**：LLM Hub、AgentRunner、WebSocket、Models Hub UI 全部留在 agent-service / web。
- **手在远端**：Go 单二进制 `waw-remote-agent`（无 UI），经 SSH 管道跑帧协议。
- **模型控制**：绑定远端后仍可使用完整 Hub（供应商、模型、激活、默认思考强度、会话选型）。
- **密钥**：API Key 永不落远端；私钥不入库，只存本机路径或 `~/.ssh/config` Host 别名。

## 架构

```
Browser + Models Hub
  → gateway → agent-service (TS: Hub + Runner)
      → SshRemoteBridge (OpenSSH spawn)
          → waw-remote-agent (Go, stdin/stdout JSON frames)
              → remote FS / shell（围栏在 --workspace）
```

## 帧协议

长度前缀：大端 `uint32` + UTF-8 JSON（一行逻辑消息，可含换行于 JSON 字符串内）。

请求：

```json
{
  "id": "1",
  "method": "exec",
  "token": "<启动令牌>",
  "params": { "command": "ls", "cwd": "/home/u/proj", "timeoutMs": 30000 }
}
```

成功响应：

```json
{ "id": "1", "ok": true, "result": { "stdout": "...", "stderr": "", "exitCode": 0 } }
```

失败：

```json
{ "id": "1", "ok": false, "error": "cwd outside workspace" }
```

方法：`ping` | `exec` | `read_file` | `write_file` | `stat` | `cancel` | `shutdown`。

鉴权：启动参数 `--token`；每帧须带相同 `token`。

## 远程目标字段

| 字段                     | 说明                                             |
| ------------------------ | ------------------------------------------------ |
| `name`                   | 展示名                                           |
| `host` / `port` / `user` | SSH；或用 `auth.sshConfigHost` 走 OpenSSH config |
| `auth.privateKeyPath`    | 本机私钥路径（可选）                             |
| `remoteWorkspaceRoot`    | 远端围栏根目录                                   |

会话：`remoteTargetId`；`SessionRuntimeMeta` 附带连接状态与远端根路径展示。

- Plan / `.waw`：首期仍落 **本机** `workspaceRoot`（UI/memory）；远端 shell 已分流。后续可将 Plan 写 RPC 迁到远端根。

## WS 逆向连接（预装 Agent）

```bash
# 控制面签发 token（需登录 JWT）
POST /api/remote-agents/tokens { "agentId": "pod-a" }

# Pod/VM 预装二进制后出站连入
waw-remote-agent --workspace /data/ws --token <tok> --agent-id pod-a \
  --dial-ws ws://agent-service:3001/remote-agent
```

WS 上 RPC 为**裸 JSON 消息**（WebSocket 已自带边界）；stdio/SSH 管道仍用长度前缀帧。Go 端会兼容误发的「长度前缀整包」。

也可用环境变量 `REMOTE_AGENT_SHARED_TOKEN` 作共享密钥（须同时传 `--agent-id`）。

远程目标 `auth.kind: agentWs` + `agentId` 绑定会话后，`shell_exec` / `register_tool` 动态工具 / `read_file` / `write_file` / `stat_path` 路由到该在线连接（与本机语义一致）。控制面工具（plugin install/load、plan、goal）仍在本机。

冒烟：`bash scripts/smoke-remote-agent-pod.sh` 后 `bash scripts/smoke-remote-builtin-tools.sh`（DeepSeek 官方模型；跳过 browser）。

## 本轮工具管理（模型内置）

- `register_tool`：注册临时 shell 模板工具并自动 advertise
- `disable_tools` / `enable_tools`：临时从本轮 tools[] 隐藏/恢复
- `list_run_tools`：查看 disabled / advertised

## 非目标（首期）

密码交互登录、跳板链、端口转发 UI、远端重做 Hub、商业加壳（仅 `ldflags -s -w`）。
