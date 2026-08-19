# 自托管 E2B sandbox 连接器（工程计划，Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中
- 目标：把 `e2b_sandbox` 工具升级为自托管 E2B 连接器，在 agent-service 装配并支持对话中执行命令。

## 1. 明确目标、非目标、验收标准（clarify-scope）

### 目标

- 新增 Sandbox 连接器：连接**自托管 E2B**（非本地 debug envd）。
- **按需连接**：不常驻长连接；每次执行命令时建立/复用连接。
- **休眠 resume**：sandbox 可能休眠（paused），每次执行前用 `Sandbox.connect` 自动 resume。
- agent-service 初始化时装配连接器（注册配置：`E2B_API_KEY` / `E2B_DOMAIN` / `E2B_API_URL` / `E2B_SANDBOX_URL`）。
- 对话中经 `e2b_sandbox` 工具执行命令/文件操作，本地做连接转化（对齐现有工具模式）。

### 非目标（本次不做）

- 不改 `shell_exec` 路由（用户明确继续用 `e2b_sandbox` 工具，不走现有 SSH 远程目标体系）。
- 不接入 `runCommandInToolContext` 的 SSH 路由。
- 不实机连自托管 E2B（依赖外部部署，环境后置；单测 mock）。

### 验收标准

- [ ] `e2b-sandbox.tool.ts` 的连接器改为连接自托管：`Sandbox.create` / `Sandbox.connect` 传 `apiKey`/`domain`/`apiUrl`/`sandboxUrl`（读 env）。
- [ ] 连接器支持「按需连接 + 会话复用」：缓存 sandboxId，每次执行前 `Sandbox.connect(sandboxId)`（自动 resume 休眠）。
- [ ] agent-service 初始化（`onModuleInit` 或启动装配）时初始化连接器配置。
- [ ] `e2b_sandbox` 工具子操作（run_command / write_file / read_file / list / kill）走自托管连接。
- [ ] 单测：mock E2B SDK，覆盖连接创建、按需复用、休眠 resume、run_command、连接失败。
- [ ] typecheck / 相关测试 / build 通过。

## 2. 影响面（谁依赖、改哪些层）

### 改动层：仅 agent-service 的 e2b 工具/连接器（纯增量，不碰 SSH 远程体系）

- 改 `services/agent-service/src/business/tools/e2b-sandbox.tool.ts`：
  - 连接器从「每次 `Sandbox.create`（debug 本地）」改为「自托管 E2B + 按需连接 + 会话复用 + 休眠 resume」。
  - 新增连接器抽象（可注入）：负责 `Sandbox.create`（建沙箱）/ `Sandbox.connect(sandboxId)`（复用+自动 resume 休眠），读 `E2B_API_KEY`/`E2B_DOMAIN`/`E2B_API_URL`/`E2B_SANDBOX_URL`。
  - handler 子操作经连接器执行（run_command / write_file / read_file / list / kill）。
- 新增（可选）`services/agent-service/src/business/tools/e2b-sandbox.connector.ts`：连接器实现。
- 改 `services/agent-service/src/business/tools/index.ts`：装配连接器（传配置）。
- 改 `services/agent-service/test/e2b-sandbox.tool.test.ts`：更新为 mock 连接器（自托管）。

### 依赖注入

- 复用 `WorkspaceSettingsService`（黑名单）+ `ToolContext`（signal/sandboxRoot/HITL）。
- 不新增 Nest provider（工具 handler 仍是工厂函数，连接器作为参数传入）。

### 不受影响

- `SshRemoteService` / `RemoteRpcClient` / `runCommandInToolContext`：零改动（用户明确不接入 SSH 路由）。
- gateway / auth / web / shared-types：零改动。
- 现有其它工具：不触碰。

### 风险

- 低：改动集中在 e2b 工具；连接器可注入，单测 mock，不依赖真实自托管环境。

## 3. 分步实现计划（每步可验证）

### Step 3.1 新增连接器 `e2b-sandbox.connector.ts`

- `interface E2bSandboxConfig { apiKey?: string; domain?: string; apiUrl?: string; sandboxUrl?: string; template?: string }`
- 从 env 读默认配置：`E2B_API_KEY` / `E2B_DOMAIN` / `E2B_API_URL` / `E2B_SANDBOX_URL` / `E2B_TEMPLATE`。
- `E2bSandboxConnector`：
  - `private sandboxId?: string`，`private sandbox?: SandboxLike`。
  - `ensureSandbox()`：无 `sandboxId` → `Sandbox.create({ ...config })` 建沙箱缓存 id；有 `sandboxId` → `Sandbox.connect(sandboxId, { ...config })`（自动 resume 休眠）。
  - `run(command, opts)` / `writeFile(path,data)` / `readFile(path)` / `info()` / `kill()`。
  - 注入 `SandboxFactory`（`create`/`connect` 的封装，单测 mock 掉真实 `e2b` import）。
- 验证：typecheck 通过。

### Step 3.2 改造 `e2b-sandbox.tool.ts` 用连接器

- 替换 `defaultE2bConnector`：handler 持有 `E2bSandboxConnector` 实例，子操作调 `connector.run/...`。
- 保留黑名单 HITL、action 校验、ToolContext 复用。
- `registerE2bSandboxTool(registry, settings, connector?)`：connector 可注入（单测传 mock connector）。
- 验证：typecheck 通过。

### Step 3.3 装配连接器

- `tools/index.ts` 的 `registerE2bSandboxTool(registry, settings)` 默认创建自托管连接器（读 env）。
- 验证：`registerBuiltinTools(settings)` 后 `e2b_sandbox` 仍注册成功。

### Step 3.4 更新单测 `e2b-sandbox.tool.test.ts`

- mock `SandboxFactory`（fake connector）：覆盖建沙箱、按需复用（二次调用不重建）、休眠 resume（connect 被调）、run_command/文件/kill/list、连接失败。
- 验证：`test/e2b-sandbox.tool.test.ts` 全绿。

### Step 3.5 回归

- typecheck + `test/tool-registry.test.ts` + agent-service build。
- 验证：无新增失败。

## 4. 按计划实现（已完成）

- ✅ 新增 `services/agent-service/src/business/tools/e2b-sandbox.connector.ts`：
  - `E2bSandboxConnector`（按需连接 + 会话复用 + 休眠 resume）。
  - `SandboxFactory` 抽象（create/connect），生产用 `realE2bSandboxFactory`（动态 import e2b，连自托管），单测注入 fake。
  - 读 env：`E2B_API_KEY` / `E2B_DOMAIN` / `E2B_API_URL` / `E2B_SANDBOX_URL` / `E2B_TEMPLATE`。
  - `ensureSandbox()`：无 sandboxId → create；有 → connect（自动 resume 休眠）；`kill` 先 ensure 再销毁。
- ✅ 改造 `e2b-sandbox.tool.ts`：handler 持有 `E2bSandboxConnector`，子操作 run_command/write_file/read_file/list/kill 经连接器执行；保留黑名单 HITL + action 校验。
- ✅ 装配：`registerE2bSandboxTool(registry, settings, connector?, config?)`，默认创建自托管连接器（读 env）；`tools/index.ts` 无需改动（签名兼容）。
- ✅ 单测：`test/e2b-sandbox.tool.test.ts`（13 用例，含按需创建/复用/resume/黑名单/文件/kill/list/连接失败/注册/注入）。

## 5. 测试与手动验收（已完成）

- ✅ `pnpm --filter @waw/agent-service typecheck` 通过。
- ✅ `test/e2b-sandbox.tool.test.ts` 13/13 通过。
- ✅ `test/tool-registry.test.ts` + `test/agent-runner.test.ts` 16/16 通过。
- ✅ 完整套件：274 通过 / 4 失败（4 个既存无关：llm-hub OCR seed、prisma-conversation-memory Redis）。
- ✅ `pnpm --filter @waw/agent-service build` 通过。
- ✅ lint 通过。
- ⏸ 实机连自托管 E2B：本次不做（环境后置，单测 mock）。

## 6. 同步规范 / README

- 无架构决策变更（仍为方案 A：agent-service 直连 SDK + 内置工具，改用自托管连接器）。
- README/CLAUDE.md 未维护内置工具清单，无需改动。
- 本计划文档即功能说明。
