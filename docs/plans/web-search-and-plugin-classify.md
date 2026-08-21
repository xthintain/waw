# web_search 内置工具 + 插件自动分类（工程计划，Q74 / scaffold feature）

- 分支：`feature/e2b-sandbox-tool`
- 状态：进行中

## 1. 明确目标、非目标、验收标准（clarify-scope）

### 目标

- 新增内置工具 `web_search`：调用本地 searxng（`127.0.0.1:8888`）JSON API 联网搜索，返回结构化结果（标题/URL/摘要）。
- 新增 `classify-package.ts`：安装插件时自动识别类型（skill / mcp / plugin）。
- skill 目录多 md 绑定为一个 skill（SKILL.md 为主，references/ 等为附属文档）。

### 非目标（本次不做）

- 不做 searxng 的完整管理（只消费其 JSON API；searxng 容器由 docker 单独管）。
- 不改 MCP 运行机制。

### 验收标准

- [ ] `web_search` 工具：入参 `query`（+ 可选 limit/language），调 searxng `/search?format=json`，返回结果列表。
- [ ] `classify-package.ts`：扫描安装目录，按 `SKILL.md`（skill）/ `mcpServers` 或可执行入口（mcp）/ 否则（plugin）识别。
- [ ] skill 绑定：一个 skill 目录内多个 md 视为一个 skill（主 SKILL.md + 附属文档）。
- [ ] `installFromRef` / `agentInstall` 用分类结果决定 kind（不再硬编码 mcp）。
- [ ] 单测：web_search 调用、classify 各类型、skill 多 md 绑定。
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

### 改动层：agent-service（web_search 工具 + 插件分类）

- 新增 `services/agent-service/src/business/tools/web-search.tool.ts`：`web_search` 工具（调本地 searxng JSON API）。
- 改 `services/agent-service/src/business/tools/index.ts`：注册 `web_search`。
- 新增 `services/agent-service/src/business/plugin-hub/classify-package.ts`：插件类型自动识别。
- 改 `services/agent-service/src/business/plugin-hub/plugin-hub.service.ts`（`installFromRef`/`agentInstall`/`install`）：用分类结果决定 kind，不再硬编码 mcp。
- 改 `packages/shared-types/src/index.ts`：`SkillHubConfig` 支持多 md 绑定（如 `files?: string[]` 或目录递归约定）。
- 改测试：`web-search.tool.test.ts`、`classify-package.test.ts`。

### 依赖注入

- `web_search`：无额外依赖，直接 fetch searxng URL。
- 插件分类：纯函数（读目录结构）。

### 不受影响

- gateway / auth / web：零改动（除 shared-types 的 SkillHubConfig）。
- MCP 运行机制、e2b、envd_manage：不动。

### 风险

- 低：web_search 是新工具；分类器是纯函数，改动集中在安装路径。

## 3. 分步实现计划（每步可验证）

### Step 3.1 web_search 工具

- `web-search.tool.ts`：入参 `query`（+ limit/language），fetch `SEARXNG_URL`（默认 `http://127.0.0.1:8888`）`/search?q=&format=json&language=en`，解析 `results[]`（title/url/content），返回最多 limit 条（默认 6）。
- 注册进 `registerBuiltinTools`（`wrap`，无 settings 依赖）。
- 验证：typecheck + 真机调 searxng。

### Step 3.2 classify-package 插件分类

- `classify-package.ts`：
  - `classifyPackage(installPath)` → `PluginKind`。
  - 规则：目录含 `SKILL.md`（递归找 references/）→ `skill`；package.json 含 `mcpServers` 或依赖 `@modelcontextprotocol` / 有可执行入口 → `mcp`；否则 → `plugin`。
  - `collectSkillFiles(installPath)`：收集 SKILL.md + references/ 下 md，绑定为一个 skill 的文件列表。
- 验证：单测覆盖三类 + 多 md 绑定。

### Step 3.3 接入安装流程

- `plugin-hub.service.ts`：`installFromRef`/`agentInstall`/`install` 用 `classifyPackage` 决定 kind；mcp 才走 MCP 注册，skill 登记目录绑定。
- `shared-types`：`SkillHubConfig` 加 `files?: string[]`（绑定多 md）。
- 验证：typecheck。

### Step 3.4 单测

- `web-search.tool.test.ts`（mock fetch/searxng 返回）、`classify-package.test.ts`（skill/mcp/plugin、多 md）。
- 验证：相关测试全绿。

### Step 3.5 回归

- typecheck + lint + build + 完整测试。
- 验证：无新增失败。

## 4. 按计划实现（已完成）

- web-search.tool.ts：web_search 工具（调本地 searxng JSON API，query/limit/language，解析 results）。
- classify-package.ts：插件类型自动识别（SKILL.md→skill 多 md 绑定；mcpServers/依赖 mcp→mcp；否则→plugin）。
- SkillHubConfig 加 files（绑定多 md）。
- installFromRef 接入分类：npm 装包后按目录结构决定 kind（skill/plugin/mcp），不再硬编码 mcp。
- web_search 注册进 registerBuiltinTools。

## 5. 测试与手动验收（已完成）

- web-search 单测 5/5、classify 单测 4/4。
- typecheck / lint / build 通过。
- 真机：web_search 调 searxng 返回 3 条结果（Claude Skills vs MCP 等）。

## 6. 同步规范 / README

- 依据权威规范（Anthropic Agent Skills：目录=一个 skill，SKILL.md 主 + references 附属）。
