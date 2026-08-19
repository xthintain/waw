# e2b sandbox 连接历史与复用（工程计划，Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中
- 目标：持久化连接过的 sandbox，支持历史复用（下次直接连回）。

## 1. 明确目标、非目标、验收标准（clarify-scope）

### 目标

- 数据库建表 `waw_e2b_sandbox_history`，记录连接过的 sandbox（apiUrl/sandboxUrl/apiKey/domain/template/debug/sandboxId/createdAt/updatedAt/name）。
- 每次 `connect` / 成功建立 sandbox 时写入/更新历史。
- 工具新增：
  - `list_history`：列出历史连接的 sandbox。
  - `connect_from_history`：按历史 id（或 sandboxId）用记录配置直接连回。
- 历史复用 = 下次用 `connect_from_history` 简单连回之前连接过的 sandbox，无需重填地址。

### 非目标（本次不做）

- 不做跨用户隔离（默认全局；可按需加 userId，但本次用全局或会话）。
- 不自动清理过期历史（保留最近 N 条即可，可选）。

### 验收标准

- [ ] prisma model `WawE2bSandboxHistory` 新增，`prisma db push` 建表成功。
- [ ] store（`E2bSandboxHistoryStore`）：upsert / list / getById / getBySandboxId / 最近 N 条。
- [ ] 工具 `connect` 成功或建立 sandbox 后自动写历史（upsert）。
- [ ] 工具 `list_history` 返回历史列表（脱敏 apiKey）。
- [ ] 工具 `connect_from_history` 用历史配置连回，返回新连接配置。
- [ ] 单测：store upsert/list/get、工具 list_history、connect_from_history、自动记录。
- [ ] typecheck / lint / build / 相关测试通过。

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

### 改动层：agent-service（prisma + e2b 工具 + store）

- 改 `services/agent-service/prisma/schema.prisma`：新增 `WawE2bSandboxHistory` model。
- 改 `services/agent-service/src/db/...`：生成 client 后新增 model 访问。
- 新增 `services/agent-service/src/business/tools/e2b-sandbox-history.store.ts`：store（upsert/list/get/最近N）。
- 改 `services/agent-service/src/business/tools/e2b-sandbox.tool.ts`：新增 `list_history` / `connect_from_history` action，connect 自动写历史。
- 改 `services/agent-service/src/business/tools/e2b-sandbox.connector.ts`：暴露当前连接配置（供写历史）。
- 改 `services/agent-service/test/e2b-sandbox.tool.test.ts`：补历史相关用例。

### 依赖注入

- store 复用 `PrismaService`（有库时写 DB；无库可走文件，对齐 remote-targets store 模式）。
- 工具 handler 注入 history store（可注入 mock，单测无需真库）。

### 不受影响

- gateway / auth / web / shared-types：零改动。
- 其它工具 / envd_manage：不动。

### 风险

- 中：涉及 DB schema 变更（需 `prisma db push`）；store 用可注入模式，单测 mock 不依赖真库。

## 3. 分步实现计划（每步可验证）

### Step 3.1 prisma model

- schema.prisma 新增：
  ```prisma
  model WawE2bSandboxHistory {
    id          String   @id @default(uuid())
    name        String?
    apiUrl      String?
    sandboxUrl  String?
    apiKey      String?
    domain      String?
    template    String?
    debug       Boolean  @default(false)
    sandboxId   String?
    createdAt   DateTime @default(now())
    updatedAt   DateTime @updatedAt
    @@unique([sandboxId])
    @@index([updatedAt(sort: Desc)])
    @@map("waw_e2b_sandbox_history")
    @@schema("waw")
  }
  ```
- 验证：`prisma generate` + `prisma db push` 建表成功。

### Step 3.2 history store

- `e2b-sandbox-history.store.ts`：`E2bSandboxHistoryStore`。
  - `record(cfg)`：upsert（按 sandboxId 或地址唯一），写 apiUrl/sandboxUrl/apiKey/domain/template/debug/sandboxId。
  - `list(limit)`：最近 N 条（脱敏 apiKey）。
  - `getById(id)` / `getBySandboxId(id)`。
  - 有 prisma 写 DB；无 prisma 可走文件（对齐 remote-targets store）。
- 验证：typecheck。

### Step 3.3 工具接入历史

- connector 暴露 `currentConfig()`（当前连接配置，供记录）。
- 工具 `connect` 成功后 `history.record(config)`。
- 工具新增 action：
  - `list_history`：返回 history.list()。
  - `connect_from_history`：入参 id 或 sandboxId，取记录配置，`connector.updateConfig` + record。
- 验证：typecheck。

### Step 3.4 单测

- store：record upsert、list、getById/getBySandboxId。
- 工具：list_history、connect_from_history、connect 自动记录。
- 验证：`test/e2b-sandbox.tool.test.ts` 全绿。

### Step 3.5 回归 + db push

- `prisma db push` 到真实库；typecheck + lint + build + 相关测试。
- 验证：无新增失败。

## 4. 按计划实现（已完成）

- prisma：新增 `WawE2bSandboxHistory` model，`prisma db push` 建表 `waw_e2b_sandbox_history`。
- store：`e2b-sandbox-history.store.ts`（record upsert / list / getById / getBySandboxId，apiKey 脱敏，无库走文件）。
- connector：新增 `currentConfig()`（含 sandboxId，供写历史）。
- 工具：`E2B_ACTIONS` 增 `list_history` / `connect_from_history`；connect 成功自动 `history.record`；handler 注入 history store。

## 5. 测试与手动验收（已完成）

- typecheck / lint / build 通过。
- e2b 单测 20/20（含历史 3 项：connect 自动记录、connect_from_history 复用、记录不存在报错）。
- 完整套件 297 通过 / 4 既存无关失败。
- 实测：connect 局域网 → list_history → 切本地 → connect_from_history 连回（from: eh-xxx）。

## 6. 同步规范 / README

- 无架构决策变更；README 未维护工具清单，无需改。
