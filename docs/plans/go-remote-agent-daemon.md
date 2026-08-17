# Go 远程 agent 守护进程 + 内置工具（clarify-scope）

> 遵循 scaffold「feature」模板。方案甲（已确认）：daemon 与 worker **各连控制面 WS**，角色用 agentId 区分。

## 目标（Goal）

1. 将 `native/waw-remote-agent`（Go）改造成 **daemon + worker 双进程**：
   - **daemon**（常驻 supervisor）：以 `--daemon` 启动，以 **`<agentId>:daemon`** 连控制面 WS，负责派生/监督/重启 worker，并处理 daemon 级 RPC。
   - **worker**（工具面）：同一 binary 以 worker 方式运行，以 **`<agentId>`** 连控制面 WS，提供 `exec/read_file/write_file/stat/cancel/ping` 等既有 RPC（协议与现状一致）。
2. 新增**模型内置工具**（如 `remote_agent_daemon`），参数 `agentId` + `action(stop|start|restart|status)`：
   - `stop`：经控制面转发到目标 daemon，**关闭 worker**（保留 daemon 常驻）。
   - `start` / `restart`：经 daemon **重启 worker**。
   - `status`：上报 daemon 与 worker 状态。
   - 可**指定任意远程 agent**（agentId）。
3. NestJS 控制面（agent-service）**只转发命令**：内置工具调用 `RemoteAgentHub.call('<agentId>:daemon', 'daemon_<action>', ...)` 下发到目标 daemon。
4. （附带，已完成）为 agent-service 加 `NODE_OPTIONS=--max-old-space-size=1024` 限制 Node 堆，缓解 major GC CPU 尖峰/卡顿。

## 非目标（Non-goals）

- 不做 worker 复用 daemon 连接的工具面转发（工具面保持 worker 自身连 WS）。
- 不改控制面 hub 的既有工具面路由（worker 仍用 `agentId`，daemon 用 `agentId:daemon`）。
- 不引入 systemd 级重写（daemon 作为 agent 内部 supervisor）。
- 不做跨机 daemon 心跳持久化（进程内监督即可）。

## 验收标准（Acceptance）

- A. `waw-remote-agent --daemon ...` 启动后，控制面同时可见 `<agentId>`（worker）与 `<agentId>:daemon` 两个在线连接。
- B. 调用内置工具 `remote_agent_daemon{agentId, action:stop}` → worker 进程被关闭，daemon 进程仍在、连接仍在。
- C. 再调 `action:start`（或 `restart`）→ daemon 重新拉起 worker，工具面恢复。
- D. `action:status` 返回 daemon 存活 + worker 运行/停止状态。
- E. 内置工具对所有模型可用（注册进 registry 的 agent 工具集）。
- F. worker 意外退出时 daemon 自动重启（默认 on-failure 语义）；显式 `stop` 后不再自启，直到 `start`。
- G. Go 单测通过；agent-service typecheck 通过。

## 关键设计决策（默认采用，未再逐项询问）

1. **worker 独立连 WS** 到控制面 `agentId`（复用现状协议）；daemon 独立连到 `agentId:daemon`。二者并存于 `hub.byId`。
2. **worker 意外退出 → daemon 自动重启**；**显式 `daemon_stop` → 不再自启**，直到 `daemon_start`。
3. **内置工具**加入 `registerAgentTools` 系列（远程/agent 工具集），对所有模型可用。

## 影响面（blast-radius）

| 文件                                                                          | 改动                                                                                 |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `native/waw-remote-agent/main.go`                                             | 新增 `--daemon` / `--worker` 模式分发；daemon 派生 worker 子进程                     |
| `native/waw-remote-agent/daemon.go`（新）                                     | daemon 主体：派生/监督/重启 worker；处理 `daemon_stop/start/restart/status` RPC      |
| `native/waw-remote-agent/protocol.go`                                         | worker 保持现状；`shutdown` 语义在 worker 模式=退出本进程（daemon 捕获后按策略重启） |
| `native/waw-remote-agent/main_test.go`                                        | 补 daemon status 等单测                                                              |
| `services/agent-service/src/business/tools/index.ts`                          | `registerAgentTools` 注册新增 `remote_agent_daemon` 工具                             |
| `services/agent-service/src/business/tools/remote-agent-daemon.tool.ts`（新） | 内置工具实现：调 `RemoteAgentHub.call('<id>:daemon', 'daemon_<action>')`             |
| `services/agent-service/src/business/remote/remote-agent-hub.ts`              | 无需改动（call 已支持任意 agentId）；仅确认 `agentId:daemon` 连接在线判定            |
| `services/agent-service/src/business/remote/remote-agent-token.service.ts`    | daemon 连入需 enrollment/共享 token，`agentId:daemon` 作为独立 agentId               |
| `infra/systemd/waw-agent-service.service`                                     | 已加 NODE_OPTIONS（独立完成）                                                        |

依赖方向：TS 控制面只转发命令到远端 daemon，不在本地执行 agent 启停。

## 分步实现计划（write-plan，每步可验证）

1. **Go main 模式分发**：`main.go` 加 `--daemon` / `--worker` 标志；`--daemon` 走 daemon 主体，`--worker` 走现有 agent 主体。
2. **Go daemon 主体（daemon.go）**：
   - 保存启动参数（workspace/token/agentId/dial-ws）
   - 派生子进程 worker（同一 binary，`--worker ... agentId` + 拼接 dial-ws）
   - 监督 worker：非显式 stop 时崩溃自动重启（on-failure）
   - 用 `<agentId>:daemon` 连控制面 WS，`serveWS` 处理 daemon 级 RPC
   - RPC：`daemon_status` -> json(daemon:alive, worker:{running/stopped,pid})；`daemon_stop` -> 显式停 worker（标记 stopped，不重启）；`daemon_start` -> 拉起 worker；`daemon_restart` -> stop+start
3. **Go 单测**：daemon status 序列化、命令分派；现有测试保持通过。
4. **控制面工具（remote-agent-daemon.tool.ts）**：`remote_agent_daemon{agentId, action}`，`hub.call(agentId+':daemon', 'daemon_'+action, {})`，映射响应；离线时报错。
5. **注册**：tools/index.ts `registerAgentTools` 里注册该工具（依赖 RemoteAgentHub 注入）。
6. **验证**：`go test ./...`、agent-service typecheck、手动冒烟（daemon 起 worker → stop → start）。

## 回归验证（test-verify）

### 自动化

- Go：`go vet ./...` 通过；`go test -count=1 ./...` 6 测试全通过（含新增 `daemon_test.go` 3 项：status alive、stop 状态机、start/restart 分派）；`build.sh` 产出 `dist/waw-remote-agent`（4.8MB）。
- TS：`pnpm --filter @waw/agent-service typecheck` 通过；`remote-agent-daemon.tool.test.ts` 5 测试通过（status/stop/start/restart 转发 + 离线/非法 action 错误）。
- `remote-agent.test.ts`（5）通过：hub.call 机制未回归。

### 手动验收要点（端到端）

1. **已补真实端到端：`e2e_daemon_test.go`（TestDaemonEndToEnd）通过** —— 用 httptest 假控制面 + 真实 `dist/waw-remote-agent --daemon` 二进制，验证：
   - daemon 以 `<agentId>:daemon` 连入控制面 WS
   - daemon 派生 worker 子进程
   - `daemon_status` → daemon alive
   - `daemon_stop` → worker 停止、**daemon 仍响应**（worker:stopped）
   - `daemon_start` → worker 拉回
2. 控制面已能识别并容纳两类连接：`<agentId>`（worker 工具面）与 `<agentId>:daemon`（daemon 命令面）——`remote-agent.gateway.ts` 对 agentId 无形式限制，`hub.attach` 以 agentId 为 key，二者不冲突。
3. 用 `remote_agent_daemon{agentId, action}` ：
   - `status` → `hub.call('<id>:daemon','daemon_status')` 返回 daemon alive + worker 状态
   - `stop` → worker 进程被杀，daemon 常驻连接仍在
   - `start/restart` → daemon 派生/重启 worker
4. 说明：真实端到端需部署新版 `dist/waw-remote-agent`（以 `--daemon --dial-ws ...` 运行）并访问控制面，未在本机跑通完整 WS 场景（需要目标机）；Go 单测 + TS 工具单测已覆盖命令分派与转发。

### 已知、与本功能无关

- `prisma-conversation-memory.test.ts` 3 项失败为 pre-existing（依赖 redis/PG 降级 mock 行为，文件与本功能零交集）。

## 交付与文档同步（docs-sync）

- 更新 `native/waw-remote-agent/README.md`：新增 daemon 模式运行说明、两种模式、daemon RPC 表、内置工具用法。
- 本文件（go-remote-agent-daemon.md）即 daemon 设计文档，已含目标/验收/影响面/计划/回归。
- 既有帧协议文档 `docs/plans/2026-08-15-ssh-go-remote-agent.md` 的 worker 协议不变（daemon 复用同帧格式，method 用 `daemon_*`）。
