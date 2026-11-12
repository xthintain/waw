# 仓库冗余 / 死代码 / 循环依赖清理（2026-11-12）

范围：pnpm workspace 内全部 TS/JS（`services/*` `packages/*` `web` `tui` `scripts` `tools/pdb`）

- 两个 Go 模块。`desktop/` 不参与本轮（见「未改」）。

## 方法

- 循环依赖：用 TypeScript 源码的 import 图做 SCC。**只把未标 `type` 的 import 记为运行时边**
  ——`import type` 在 `verbatimModuleSyntax` 下被擦除，不会产生运行时环；不分类型/值会把
  无害的类型环误报成运行时环。
- 死代码 / 依赖：`knip`（`pnpm dlx knip`，临时 `knip.json` 配好各包 entry 后运行，跑完删除）
  - 对每条候选做 `rg` 人工复核。Go 侧 `go vet ./...`。
- 冗余：跨包按内容哈希比对逐字节相同文件；统计 `desktop/backend` 与 `services/agent-service`
  的同名文件与最近提交。

## 发现（修复前）

| 类别        | 数量 | 说明                                                                                                                                     |
| ----------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 运行时环    | 2 组 | `packages/logger` 入口 ↔ HTTP 拦截器；agent-service gateway 7 文件（34 条运行时边）                                                      |
| 类型环      | 7 组 | 其余 SCC 全部由 `import type` 构成，运行时无影响                                                                                         |
| 死文件      | 1    | `tui/src/plugins/workflow/layers.ts`（32 行，零引用；tui 的 progress/execute 不用分层）                                                  |
| 死导出      | 2    | `registerMcpServers`（41 行文件里仅 `connectMcpServer` 被使用）；`createTokenCoalescer` + 弃用别名 `TokenCoalescer`                      |
| 无用依赖    | 7    | gateway：`@nestjs/platform-ws` `@nestjs/websockets` `pino-http`；auth：`@nestjs/passport` `passport` `passport-oauth2` `@types/passport` |
| 多余 export | 202  | knip 报「导出但无人 import」，绝大多数是「同一文件内部使用却写了 export」，不是死代码                                                    |
| 跨包重复    | 3    | `syntax-check-languages.ts`、`syntax-check-parse.ts`（agent-service ↔ tui 逐字节相同）；`tool-output-sanitize.ts`（tui ↔ web）           |

`desktop/backend`（279 文件 / 44.7k 行）与 agent-service 同名 240 文件、33 个逐字节相同，但它是
**进行中的拆分**（当天仍有提交 `a95399c6`「sink the tool contract」），不是遗弃代码，未动。

## 改动

1. **拆 logger 循环**：核心实现移到 `packages/logger/src/logger-core.ts`，`index.ts` 只做
   `export *` + 导出 `LoggingInterceptor`；拦截器改为从 `./logger-core.js` 取值，不再经包入口。
   对外导出面不变。
2. **拆 gateway 循环**：共享值/类型（`log`、`OPEN`、`IN_PROGRESS_PERSIST_MS`、
   `CONTEXT_HARD_LIMIT_RATIO`、`ActiveRun`、`AuthedSocket`）下沉到
   `services/agent-service/src/api/agent-gateway-shared.ts`；6 个 handler 只从那里取值，对
   `AgentGateway` 一律 `import type`（Nest DI 需要值的地方除外：`app.module` / `sessions.controller`）。
3. **删死代码**：`tui/src/plugins/workflow/layers.ts`、`register-mcp.ts` 的 `registerMcpServers`、
   `token-coalesce.ts` 的 factory 与弃用别名（测试改用 `StreamTextCoalescer`）。
4. **删无用依赖**：上表 7 个；`pnpm install` 后 workspace 减少 20 个包。
5. **未动**：`@prisma/client`（`prisma generate` 工具链依赖，保留）、`pino-pretty` /
   `@repomix/tree-sitter-wasms` / `@fontsource/*` / `tailwindcss` / `node-pty`（knip 误报：
   动态 `require.resolve`、CSS `@import`、PTY 测试专用）、202 个多余 export（噪声大、收益低）、
   3 组跨包重复（抽共享包属架构改动，单独评估）、`services/workspace-service`（按文档保留的预留空壳）。

## 验证

- 运行时环：重扫 **0 组**（1295 个文件）。
- `pnpm typecheck`（agent-service / gateway / auth-service / logger 逐一验证）干净。
- `pnpm lint` 通过（exit 0）；`pnpm test` 全 workspace 通过（tui 223 文件 / 2128 passed，
  agent-service 113 文件 / 677 passed 等，exit 0）。
- `go vet`：`native/bdy-core` / `native/waw-remote-agent` 干净。
- 改动文件 `prettier --check` 干净（只跑改动文件，不跑全量——`desktop/vscode` 会让全量必失败）。
