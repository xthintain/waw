# 全仓架构整理执行记录（P1–P7）

计划原文：`.claude/plans/velvety-leaping-breeze.md`（本文件只记录落地结果与偏差）。
规则固化：P1–P7 形成的边界经验已成为全仓硬规则，见根 `CLAUDE.md`「模块与方法隔离」、`AGENTS.md` 同文摘要与 `docs/project-principles.md` 四之十四；门禁与契约归属见 `docs/architecture.md` §2.1。
分支：`refactor/architecture-cleanup`；每阶段一个 commit，行为不变（协议/路由/DB/事件名/UI 不变）。

## 阶段结果

| 阶段 | 内容                                                                                                                                                                                                                                                       | 验证                                                                                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1   | 新增 `scripts/check-boundaries.mjs`（zone 规则 + 基线 ratchet + `--cycles`）、`scripts/boundaries-baseline.json`；按目录 ESLint `no-restricted-imports`；`pnpm lint` = ESLint + 边界脚本；架构文档补边界表                                                 | `check-boundaries` + `pnpm lint` + `pnpm -r typecheck` 全绿；初始基线 30 条存量                                                                                 |
| P2   | 后端接缝：`business/tools/{contracts,ports}.ts`、`workflow/runner/ports.ts`、subagent 端口化；`shared/image-b64-cache-janitor.ts` 迁入 business；`McpServerConfig` 迁到 config                                                                             | agent-service typecheck/test/build；stream/compress/workflow smoke                                                                                              |
| P3   | run 循环从 `api/agent-gateway-run.ts` 移到 `business/agent-gateway/`；bdy restore saga 与 workspace fs 离开 controller；gateway 代理按 URL 前缀拆文件（装饰器与注册顺序不变）                                                                              | agent-service + gateway typecheck/test/build；smoke；8787 真实对话                                                                                              |
| P4   | `business/tools/` 按角色拆 `builtin/` `surface/` `workflow/` `host/`，`index.ts` 仍是唯一 barrel；工具名/注册顺序不变                                                                                                                                      | agent-service typecheck/test/build；smoke                                                                                                                       |
| P5   | web 分层：`lib/chat-run-status.ts` 解 `ChatStatusBar ↔ chat-run-clock`；`useChatLlmControls` 进 hooks；抽出 `components/ui/Modal`；`components/chat/public.ts` 作为工程树唯一入口；ui store 拆 shell/conversation；工程树 handler 移入 `services/tree-api` | web typecheck/test/build；8787 浏览器几何验证                                                                                                                   |
| P6   | desktop：`tui-bridge.ts` → `agent/tui-host-transport.ts` + `agent/tui-host-api/`（按域分组、`index.ts` 唯一入口）；`Settings.tsx` 拆分节；`store/reducer.ts` 按 action 族拆、对外仍是单个 `reducer`；`feed-types.ts` 断 7 节点 SCC                         | desktop `tsc --noEmit` + 584 tests + build；tui typecheck/test/build；`scripts/desktop-stability/scenarios.mjs` 7 场景；真实应用（设置/聊天/内置 Skill/工程树） |
| P7   | 契约去重与收尾（见下）                                                                                                                                                                                                                                     | `pnpm -r typecheck test build`、`pnpm lint`、smoke、desktop 全链                                                                                                |

## P7 明细

- `AuthResult` 唯一来源 `packages/shared-types/src/auth.ts`；auth-service 新增 `@waw/shared-types` 依赖并 re-export，web `services/api.ts` 改为 re-export。
- `LlmWireFormat` / `LlmAuthStrategy` / `LlmMessage` / `LlmUserContent(Part)` 唯一来源 `shared-types/src/{llm,llm-wire}.ts`；`@waw/llm-compat` 新增 `@waw/shared-types` 依赖并 re-export；agent-service `business/llm-provider.ts` 与 `shared/llm-content.ts`（已删除）改为走 `@waw/llm-compat` / shared-types。
- TUI wire 叶子类型收进 `shared-types/src/tui-wire.ts`：`TuiToolStatus`、`TuiAttachmentMeta`、`TuiFileEdit`、汇报（`TuiReport*`）、画廊（`TuiPresent*`）、后台任务（`TuiTask*`）。tui 侧保留原导出名做别名（`ToolStatus` / `FileEditSummary` / `Report*` / `PresentItemWire` / `TaskSummary` 等），desktop 从 `agent/tui-types.ts` re-export，导入路径不变。
- `tui` 声明 `@waw/shared-types` 依赖。
- 新增 `web/test/shared-frontend-utils.test.ts`：`slash/parse.ts`（web↔desktop）与 `tool-output-sanitize.ts`（web↔tui↔desktop）字节一致性。
- 新增 `desktop/agent-desktop/src/agent/tui-types.test.ts`：扫描宿主源码，断言桌面事件名 ⊆ 宿主事件名（外加 3 个桥事件）、流块 kind 一致。
- P1 的 4 条 warn 规则（边界脚本 + ESLint）全部翻成 error；`boundaries-baseline.json` 由 30 → **0**：
  - `web/src/hooks/use-agent-chat-session.ts` 不再 import 组件：`ChatSubmitPayload` 移到 `web/src/lib/chat-submit.ts`（ChatInput / TreeComposer 同步收敛并保留导出）。
  - `desktop/.../catalog.test.ts` 的 web 字典可比性测试保留，规则里对纯字典文件 `web/src/lib/tool-catalog.ts` 做显式 allow。
- 文档：`docs/architecture.md` §2.1 补「契约归属」与「已知重复、刻意暂不合并」；根 `CLAUDE.md` 补边界门禁与 shared-types 新文件；`desktop/CLAUDE.md` 补 TUI 宿主客户端分层。

## 刻意保留的偏差

- **`tui/test/web-event-parity.test.ts` 仍读源码**，没有改成包 import：事件名只存在于类型里，没有运行时清单；读 `shared-types/src/agent-events.ts` 还能让测试不依赖 `dist/` 构建顺序（该决定写在测试头注释里）。
- **`LLM_REASONING_EFFORTS` 仍是 llm-compat 本地常量**：该包编译为 CommonJS，从 ESM 的 shared-types 取运行时值会引入 `require(esm)` 依赖；取值一致性由 `packages/llm-compat/test/reasoning-parity.test.ts` 守住。
- **未合并的重复**：`StreamBlock`、`AgentEvent` vs `TuiAgentEvent`、`ContextStats`、`Suggestion`、`Parallel*`、`normalize-markdown.ts`（三份已漂移）。理由与差异逐项记在 `tui-wire.ts` 头注释与 `docs/architecture.md` §2.1。
