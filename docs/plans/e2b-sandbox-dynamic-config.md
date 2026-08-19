# e2b_sandbox 动态连接地址（工程计划，Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中
- 目标：让 `e2b_sandbox` 工具能动态设置/修改 sandbox 连接地址，访问局域网内自托管 E2B，而非写死本地 URL。

## 1. 明确目标、非目标、验收标准（clarify-scope）

### 目标

- 连接器支持**运行期更新配置**：`apiUrl` / `sandboxUrl` / `apiKey` / `domain` / `template` / `debug`。
- 工具新增 `connect`（设置连接参数并重连）与 `get_config`（查看当前连接配置）两个子操作。
- 修改地址后，后续执行（run_command / 文件操作）连到新地址的 sandbox。
- 支持局域网自托管 E2B（如 `http://192.168.x.x:3000` / `http://192.168.x.x:49983`），不依赖本地 envd。

### 非目标（本次不做）

- 不做多连接并发池（一次一个 active 连接）。
- 不持久化连接配置（进程重启回默认 env）。
- 不暴露任意命令（仍走固定 action + 黑名单 HITL）。

### 验收标准

- [ ] `E2bSandboxConnector.updateConfig(partial)`：合并更新配置并**断开/重置当前连接**（下次 ensure 用新地址）。
- [ ] `E2bSandboxConnector.getConfig()`：返回当前生效配置（脱敏 apiKey）。
- [ ] 工具 `connect` action：入参 apiUrl/sandboxUrl/apiKey/domain/template/debug，调用 updateConfig。
- [ ] 工具 `get_config` action：返回当前连接配置。
- [ ] 单测：覆盖 updateConfig 重置连接、getConfig 脱敏、connect 后连到新地址、无新地址回退默认。
- [ ] typecheck / 相关测试 / build 通过。

## 2. 影响面（谁依赖、改哪些层）

（待补）

## 3. 分步实现计划（每步可验证）

（待补）

## 4. 按计划实现

（待补）

## 5. 测试与手动验收

（待补）

## 6. 同步规范 / README

（待补）

## 2. 影响面（谁依赖、改哪些层）

### 改动层：仅 agent-service 的 e2b 连接器与工具（纯增量）

- 改 `services/agent-service/src/business/tools/e2b-sandbox.connector.ts`：
  - `E2bSandboxConnector` 增加 `updateConfig(partial)`（合并 + 断开重置连接）与 `getConfig()`（脱敏）。
  - `config` 从 readonly 改为可变（可运行期更新）。
- 改 `services/agent-service/src/business/tools/e2b-sandbox.tool.ts`：
  - `E2B_ACTIONS` 增加 `connect`、`get_config`。
  - 工具 inputSchema 增加 apiUrl/sandboxUrl/apiKey/domain/template/debug 参数。
  - handler 增加 connect/get_config 分支。
- 改 `services/agent-service/test/e2b-sandbox.tool.test.ts`：补 connect/get_config 用例。

### 依赖注入

- 复用现有 `E2bSandboxConnector` + `realE2bSandboxFactory`（已支持注入）。无新增 Nest provider。

### 不受影响

- gateway / auth / web / shared-types：零改动。
- 现有其它工具：不触碰。
- envd_manage：不动。

### 风险

- 低：连接器已可注入；updateConfig 只影响本工具实例连接，不影响其它。

## 3. 分步实现计划（每步可验证）

### Step 3.1 连接器支持动态配置

- `E2bSandboxConnector.config` 改为可变（非 readonly）。
- 新增 `updateConfig(partial: Partial<E2bSandboxConfig>)`：合并进 config，并**断开当前连接**（若已连接则 kill/置空 sandbox、sandboxId），使下次 ensure 用新地址。
- 新增 `getConfig()`：返回当前 config，`apiKey` 脱敏（只留后 4 位或掩码）。
- 验证：typecheck。

### Step 3.2 工具新增 connect / get_config

- `E2B_ACTIONS` 加 `'connect'`、`'get_config'`。
- inputSchema 增加：`apiUrl`/`sandboxUrl`/`apiKey`/`domain`/`template`/`debug`（connect 用）。
- handler 分支：
  - `connect`：读入参，调 `connector.updateConfig`，返回新配置（脱敏）。
  - `get_config`：返回 `connector.getConfig()`。
- 验证：typecheck。

### Step 3.3 单测

- 覆盖：updateConfig 后旧连接断开且新地址生效、getConfig 脱敏 apiKey、connect action 调 updateConfig、get_config 返回配置、无地址时 connect 回退保留原配置。
- 验证：`test/e2b-sandbox.tool.test.ts` 全绿。

### Step 3.4 回归

- typecheck + lint + build + 相关测试。
- 验证：无新增失败。

## 4. 按计划实现（已完成）

- 连接器：`config` 改为可变；新增 `updateConfig(partial)`（合并 + 断开重置连接）、`getConfig()`（apiKey 脱敏）。
- 工具：`E2B_ACTIONS` 增 `connect` / `get_config`；inputSchema 增 apiUrl/sandboxUrl/apiKey/domain/template/debug；handler 增对应分支。
- 单测：增 4 用例（connect 重置连接、get_config 脱敏、connect 保留原配置、非法 action）。

## 5. 测试与手动验收（已完成）

- typecheck ✅ / lint ✅ / build ✅
- e2b-sandbox 单测 17/17 ✅；完整套件 294 通过 / 4 既存无关失败。

## 6. 同步规范 / README

- 无架构决策变更；README 未维护工具清单，无需改。
