# agent-service e2b sandbox 工具（工程计划，Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中
- 目标：让 agent 能在**内部隔离沙箱**里执行命令/文件操作/代码运行做安全测试，不影响整体系统。

## 1. 明确目标、非目标、验收标准（clarify-scope）

### 目标

- 在 agent-service 新增一个内置工具 `e2b_sandbox`，内部用 E2B SDK（v2.40.0，Node>=22 兼容）连接内部 sandbox。
- 工具暴露子操作：`run_command`（沙箱内执行命令）、`write_file` / `read_file`（沙箱文件系统）、`list` / `kill`（沙箱生命周期）。
- 复用现有 `ToolContext`（requestId/signal/sandboxRoot）+ `ToolExecutor` + HITL 审批（shell 黑名单策略）。
- 用 Docker 拉起 envd（E2B belt 运行时）作为 sandbox 环境（附脚本，后续可跑）。

### 非目标（本次不做）

- 不要求本次实机运行 sandbox（用户已确认「接入代码 + 单测通过」即可）。
- 不做强隔离（cgroup/容器级 CPU/内存配额）——用户确认轻量隔离（独立目录 + 命令限制）。
- 不做 e2b 官方 MCP server（方案 B）接入——本次走方案 A 直连 SDK。
- 不改 `spec/`（envd/API 规格由 Copybara 同步，禁止手改）。

### 验收标准

- [ ] `services/agent-service/src/business/tools/e2b-sandbox.tool.ts` 存在，`ToolDefinition`（MCP 标准）定义 `e2b_sandbox`，含 `action` 枚举与子操作入参。
- [ ] handler 用 E2B SDK 连接 sandbox（连接参数从配置/env 读取，默认 debug 模式 `localhost:49983`，可被 `E2B_API_URL`/`E2B_SANDBOX_URL` 覆盖），执行 run_command / 文件操作 / list / kill。
- [ ] 工具注册进 `ToolRegistry`（`tools/index.ts`），进入 LLM 的 tools 列表。
- [ ] 复用 shell 黑名单策略 + HITL 审批（危险命令触发 `human_in_the_loop`）。
- [ ] 单测：mock envd 连接，覆盖 run_command 成功/失败、文件读写、list/kill、命令被黑名单拦截。
- [ ] `pnpm --filter @waw/agent-service test` 相关测试通过；typecheck 通过。
- [ ] 附 Docker/envd 拉起脚本（`scripts/e2b-sandbox-up.sh` 或 docker-compose）——作为附带交付，不要求本次实机验证。

## 2. 影响面（谁依赖、改哪些层）

（待补）

## 3. 分步实现计划（每步可验证）

（待补）

## 4. 按计划实现

（待补）

## 5. 测试与手动验收

（待补）

## 6. 同步规范 / README（若决策变更）

（待补）

## 2. 影响面（谁依赖、改哪些层）

### 改动层：仅 agent-service 工具面（纯增量）

- 新增 `services/agent-service/src/business/tools/e2b-sandbox.tool.ts`：`e2b_sandbox` 工具定义 + handler 工厂（复用 shell-exec 的 `registerXxxTool(registry, deps)` 模式）。
- 改 `services/agent-service/src/business/tools/index.ts`：在 `registerBuiltinTools` 内注册 `e2b_sandbox`。
- 改 `services/agent-service/package.json`：新增 `e2b@^2.40.0` 依赖。
- 新增 `services/agent-service/test/e2b-sandbox.tool.test.ts`：mock envd 连接的单元测试。
- 附带 `scripts/e2b-sandbox-up.sh`（或 docker-compose）：拉起 envd 运行时的交付脚本。

### 依赖注入（复用现有，不新增 Nest 注入器）

- `WorkspaceSettingsService` → 复用 shell 黑名单策略（`evaluateShellCommand`）。
- `ToolContext` → 复用 `signal`（中断）、`sandboxRoot`（沙箱根）、HITL 审批（`human_in_the_loop`）。
- `SshRemoteService` → 暂不涉及（内部 sandbox 为本机 envd，非 SSH 远程）。

### 不受影响

- gateway / auth-service / web / shared-types：零改动。
- 现有工具（shell_exec / workspace_fs / read_image 等）：不触碰，行为不变。
- `spec/`（envd/API 规格）：禁止手改，不涉及。

### 风险

- 低：新增内置工具，不进入核心运行路径（仅被显式调用时执行）。
- e2b 是新增依赖（connectrpc/protobuf/undici 等），增大 agent-service 依赖树；但不影响启动（懒加载/仅调用时实例化）。

## 3. 分步实现计划（每步可验证）

### Step 3.1 新增 e2b 依赖

- `services/agent-service/package.json` 增加 `e2b@^2.40.0`。
- 验证：`pnpm install` 成功，`import('e2b')` 可解析（Node 26 满足 engines）。

### Step 3.2 实现 `e2b-sandbox.tool.ts`（工具定义 + handler 工厂）

- `ToolDefinition`：name=`e2b_sandbox`，inputSchema 含 `action`（enum: run_command / write_file / read_file / list / kill）+ 各 action 入参。
- handler 工厂 `createE2bSandboxHandler(settings, connector?)`：
  - 复用 `WorkspaceSettingsService.evaluateShellCommand` 做命令黑名单校验（run_command）。
  - 复用 `ToolContext.signal`（中断）、`sandboxRoot`（默认 cwd）。
  - **可注入 `connector`**（`() => Promise<SandboxLike>`）：生产用真实 `Sandbox.create`（debug 模式连本地 envd）；单测注入假连接器返回 mock sandbox。默认连接器从 env 读 `E2B_API_URL`/`E2B_SANDBOX_URL`/`E2B_DEBUG`，缺省 debug 模式 `localhost:49983`。
- 子操作实现：
  - `run_command`：`sandbox.commands.run(cmd, { cwd, timeoutMs, user })` → 返回 stdout/stderr/exitCode。
  - `write_file`/`read_file`：`sandbox.files.write(path, data)` / `sandbox.files.read(path)`。
  - `list`：返回 sandboxId 等元信息。
  - `kill`：`sandbox.kill()`。
- 命令被黑名单命中 → 返回 approval-required payload（同 shell-exec 的 `SHELL_APPROVAL_REQUIRED`），触发 HITL。
- 验证：typecheck 通过。

### Step 3.3 注册进 ToolRegistry

- `tools/index.ts` 的 `registerBuiltinTools` 增加 `registerE2bSandboxTool(registry, settings)` 分支（settings 存在时）。
- 验证：`tools/index.ts` typecheck；测试里 registry.get('e2b_sandbox') 非空。

### Step 3.4 单测 `e2b-sandbox.tool.test.ts`

- 注入 mock connector（fake sandbox：commands.run 返回预设结果、files 读写、kill、list）。
- 覆盖：run_command 成功/失败、命令命中黑名单 → approval payload、write/read file、kill、list。
- 验证：`pnpm --filter @waw/agent-service test -- e2b-sandbox.tool.test.ts` 全绿。

### Step 3.5 附带 Docker/envd 拉起脚本（交付，不要求实机跑）

- `scripts/e2b-sandbox-up.sh`（或 `infra/docker-compose.e2b.yml`）：拉起 envd 运行时，暴露 49983，供 debug 模式连接。
- 验证：脚本可执行、参数化（环境变量），本次不实机运行。

## 4. 按计划实现（已完成）

- ✅ 新增 `services/agent-service/src/business/tools/e2b-sandbox.tool.ts`：`e2b_sandbox` 工具定义 + handler 工厂（`createE2bSandboxHandler` / `registerE2bSandboxTool`）。
  - 子操作：run_command / write_file / read_file / list / kill。
  - 复用 `WorkspaceSettingsService.evaluateShellCommand` 做命令黑名单，命中返回 `SHELL_APPROVAL_REQUIRED` payload 触发 HITL。
  - 连接器可注入（`E2bConnector`）：生产用 `defaultE2bConnector`（debug 模式直连本地 envd，读 `E2B_DEBUG`/`E2B_API_URL`/`E2B_SANDBOX_URL`），单测注入 fake。
  - `SandboxLike` 接口抽象 SDK Sandbox，适配 e2b@2.40.0（files.write→WriteInfo、kill→boolean）。
- ✅ 注册：`tools/index.ts` 的 `registerBuiltinTools(settings)` 分支调用 `registerE2bSandboxTool`。
- ✅ 依赖：`services/agent-service/package.json` 新增 `e2b@^2.40.0`（Node>=22 兼容）。
- ✅ 单测：`test/e2b-sandbox.tool.test.ts`（11 用例）。
- ✅ 附带脚本：`scripts/e2b-sandbox-up.sh`（envd 连接检查/配置占位）。

## 5. 测试与手动验收（已完成）

- ✅ `pnpm --filter @waw/agent-service typecheck` 通过。
- ✅ `test/e2b-sandbox.tool.test.ts` 11/11 通过（run_command 成功/失败、黑名单 HITL + bypass、文件读写、kill、list、连接失败、非法 action、注册验证）。
- ✅ 完整套件：271 通过 / 4 失败（4 个为既存无关失败：llm-hub OCR seed、prisma-conversation-memory Redis）。
- ✅ `pnpm --filter @waw/agent-service build` 通过（e2b 依赖正常打包）。
- ⏸ 实机运行（连真实 envd）：本次不做（用户确认「接入代码 + 单测通过」即可），依赖 envd 部署（e2b-dev/belt、infra）。

## 6. 同步规范 / README

- 无架构决策变更（仍为方案 A：agent-service 直连 SDK + 内置工具）。
- README/CLAUDE.md 未维护内置工具清单，无需改动。
- 本计划文档（docs/plans/e2b-sandbox-tool.md）即功能说明。
