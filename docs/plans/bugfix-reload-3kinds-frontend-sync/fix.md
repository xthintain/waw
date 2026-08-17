# 最小修复（已实施）

## Bug 1：reload 覆盖 MCP + Skill + Plugin 三类

### 改动：services/agent-service/src/business/plugin-hub/plugin-hub.service.ts

- `reloadAll()`：改为遍历 `store.load()` 全部已安装项（原来只遍历已激活队列 slots.queue）+ 补连 env MCP。
- 新增 `reloadEntry(stored)`：按 kind 分派真正的重载——
  - `mcp`：deactivate（关进程+unregister）→ activate（重启进程+重注册工具）
  - `skill`/`plugin`：unregister 旧工具占位（skill 本无工具）→ 重新登记入队 → 刷新元数据
- 新增 `refreshNonMcpMeta(stored)`：skill 走 `readSkillFrontmatter(config.path)` 重读 SKILL.md frontmatter（name/description），文案变化则 upsert 回 store。
- `reloadOne()`：支持 `env:` 前缀重连、skill/plugin 走 reloadEntry。
- 新增 `services/agent-service/src/business/plugin-hub/skill-meta.ts`：`readSkillFrontmatter` 解析 SKILL.md frontmatter（name/description）。
- 新增 `services/agent-service/src/business/plugin-hub/plugin-event-bus.ts`：`setPluginsUpdatedBroadcast` + `emitPluginsUpdated`（零依赖、零循环）。

### 说明

- skill 定位为文档/知识（不注册工具）——reload 时重新登记 + 刷新描述，符合 `$skill` 只给路径读文档的前端理念。
- plugin 当前后端仍无工具注册实现（保持登记），reload 保证其被重新登记入队。

## Bug 2：前端随工具变更自动刷新

### 后端

- `packages/shared-types/src/index.ts`：`AgentStreamEvent` 新增 `plugins_updated` 事件（ts / reason）。
- `services/agent-service/src/api/agent.gateway.ts`：实现 `OnGatewayInit`，在 `afterInit` 用 `setPluginsUpdatedBroadcast` 注册广播器，向所有已连接 WS client 推送 `plugins_updated`。
- plugin-hub.service.ts 各变更方法末尾补 `emitPluginsUpdated`：install / importFromConfig / update / remove / loadPlugin / unloadPlugin / reloadAll / reloadOne。

### 前端

- `web/src/stores/ui.store.ts`：新增 `pluginHubEpoch` + `bumpPluginHub`（对齐 llmHubEpoch 模式）。
- `web/src/pages/ChatPage.tsx`：抽取可复用 `loadSlashResources`；`handleEvent` 处理 `plugins_updated` → `bumpPluginHub()`；监听 `pluginHubEpoch` 变化自动重拉 slashResources。
- `web/src/components/plugins/PluginManager.tsx`：监听 `pluginHubEpoch` 变化自动调用 `refreshList()`（用 epochRef 去重）。

## 验证

- `pnpm --filter @waw/shared-types build` ✅
- `pnpm --filter @waw/agent-service typecheck` ✅
- `pnpm --filter @waw/web typecheck` ✅
- `pnpm --filter @waw/{auth-service,gateway,llm-compat,dev-runtime} typecheck` ✅

---

# 追加修复：Plan/TODO 工具与 UI 三问题

## 问题与修复

### 1&2. plan 与 todo 概念混淆 + 每条 todo 都要用户确认

- **根因**：`agent-runner.ts` 里审批通过后 `retryCtx:{planApproved:true}` 只注入当前那一次 tool 重试；`toolCtxBase` 每次 call 重新求值、默认无 planApproved，导致同一 run 内连续多次 `plan_update_todo` 每次都重新走 HITL。
- **修复**（services/agent-service/src/agents/agent-runner.ts）：
  - 引入 run 级状态 `const runPlanApproved = { value: false }`，作为 `toolCtxBase` 的 `get planApproved()` 数据源。
  - 任一 plan 写操作（plan_create/update_todo/delete_todo/clear）审批通过后，`runPlanApproved.value = true`。
  - 此后本 run 内后续 plan 写操作直接放行，不再逐个 HITL（A1 策略）。
- **UI 命名（B1）**：`PlanPanel.tsx` 标题由「Plan ·」改为「TODO 清单 ·」，按钮/确认文案同步改为 TODO 清单语义（保留「Plan 模式」作为底层模式名与 plan_* 工具契约）。

### 3. TODO UI 默认折叠为一行

- **修复**（web/src/components/chat/PlanPanel.tsx）：新增 `expanded`（默认 false，折叠为单行进度 `进度 x/n · 当前：标题`）与 `showCompleted`（默认 false，已完项不展示，可点「显示 N 项已完成」展开）；展开后展示未完成项 + 当前项，已完成项默认收拢。

## 验证

- 新增 `services/agent-service/test/agent-runner-plan-approval.test.ts`：验证「plan_create 批准后，同 run 内 plan_update_todo 不再触发 HITL」。
- `pnpm --filter @waw/agent-service typecheck` ✅
- `pnpm --filter @waw/web typecheck` ✅ / `build` ✅
- agent-service 全套测试：228 断言通过（唯一 "1 failed" 是 browser-use-mcp 网络安装的既有噪音，非断言失败）。
