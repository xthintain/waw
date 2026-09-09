# TUI 工具/插件 Hub 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `@waw/tui` 从最小工具面升级为 web-agent 式工具 hub + 插件 hub：内置工具直接可用，扩展工具（MCP stdio 插件）经 `tool::search → tool::load` 绑定进本轮广告面，支持会话级禁用、插件生命周期与 claude/codex MCP 配置导入。

**Architecture:** 方案 A——TUI 内 fork 完整闭环。所有模块 fork 自 `services/agent-service/src/business/`（mcp / plugin-hub / tools 扩展），剪 Nest DI、Prisma 双后端、npm 市场、skill、code-guard-hooks、event-bus；契约复用 `@waw/shared-types`（不改）；绑定语义与 web `RunToolSurface` 一致（广告面控制 LLM 可见性，executor 执行门 = isDisabled + ensureToolAvailable）。适配点：`ToolContext` 加 `toolSurface` 字段、executor 恢复 fork 剪除段、run-controller 每 run 建 surface。

**Tech Stack:** TypeScript + Ink 7（React 19）+ zustand（现有）；`@modelcontextprotocol/sdk ^1.30.0` + `smol-toml ^1.8.0`（新增依赖）；`zod ^4.4.3`（dev，测试 MCP mock server 用）；Vitest。

**Spec:** `docs/superpowers/specs/2026-09-08-tui-tool-plugin-hub-design.md`（计划从 spec 论证；执行者需同时读 spec 与本计划）

## Global Constraints

- fork 源路径：`services/agent-service/src/business/mcp/{mcp-client,register-mcp}.ts`、`services/agent-service/src/business/plugin-hub/{plugin-hub.service,plugin-hub-store,plugin-load-slots,plugin-ref-resolver,plugin-runtime-lifecycle}.ts`、`services/agent-service/src/business/plugin-hub/import/*.ts`、`services/agent-service/src/business/tools/{run-tool-surface,session-tool-disables,search-tools.tool,load-tools.tool,tool-management.tools,plugin-lifecycle.tools,import-plugins.tool,web-search.tool,http-fetch.tool,calculator.tool,datetime.tool}.ts`
- 剪裁铁律：**不搬** NestJS 装饰器/DI、Prisma、npm-search、npm 安装、skill-meta、code-guard-hooks、plugin-event-bus、`ui::present`、远程/工作流/plan/goal 分支
- 日志：一律 `import { layerLogger } from '../logging/index.js'`，**禁止 pino 直依赖**（`type Logger = ReturnType<typeof layerLogger>`，与 `tui/src/agent/tools/executor.ts:9` 同法）
- 工具名（MCP 标准）：`shell::exec` `fs::read_file` `fs::write_file` `misc::echo` `misc::ask_human` `cmd::apply_patch` `web::search` `web::fetch` `misc::calc` `misc::now` `tool::search` `tool::load` `shell::register` `shell::disable` `shell::enable` `shell::list` `plugin::list` `plugin::configure` `plugin::reload` `plugin::uninstall` `plugin::import`（共 21）
- 契约：所有 `ToolDefinition`/`CallToolResult`/`PluginHubEntry` 等一律来自 `@waw/shared-types`；协议改动先改 shared-types（本计划不得改 shared-types）
- Windows：`StdioClientTransport({ command, args, env })` 原生支持 win32；`web::fetch` 经 TUI `runShell` 调 curl（WIN11 自带）；不做 Linux/macOS 特判之外的平台分支
- 每任务 TDD：先写失败测试 → 跑确认失败 → 最小实现 → 跑通过 → commit（Conventional Commits）

---

### Task 1: 依赖注入 + MCP 客户端层 fork

**Files:**

- Modify: `tui/package.json`（dependencies + `@modelcontextprotocol/sdk`、`smol-toml`；devDependencies + `zod`）
- Create: `tui/src/agent/mcp/mcp-client.ts`
- Create: `tui/src/agent/mcp/register-mcp.ts`
- Test: `tui/test/mcp-client.test.ts`

**Interfaces:**

- Consumes: `ToolRegistry`（`tui/src/agent/tools/registry.ts`，已有）、`@waw/shared-types` 的 `CallToolResult`/`ToolDefinition`、`@modelcontextprotocol/sdk` 的 `Client`/`Transport`/`StdioClientTransport`/`InMemoryTransport`
- Produces（与 web 源同签名）:
  - `export interface McpServerConfig { name: string; command: string; args?: string[]; env?: Record<string,string> }`
  - `export function mcpRequestTimeoutMs(): number`（读 `MCP_CONNECT_TIMEOUT_MS`，默认 120_000）
  - `export class McpConnection { constructor(cfg: McpServerConfig, log: Logger); connect(transport: Transport): Promise<void>; close(): Promise<void>; registerTo(registry: ToolRegistry, pluginId: string, pluginName?: string): Promise<string[]> }`
  - `export function connectMcpServer(registry: ToolRegistry, cfg: McpServerConfig, pluginId: string, log: Logger): Promise<McpConnection>`
  - `export async function registerMcpServers(registry: ToolRegistry, configs: McpServerConfig[], log: Logger): Promise<void>`

- [ ] **Step 1: Write the failing test** `tui/test/mcp-client.test.ts`（fork 自 `services/agent-service/test/mcp-client.test.ts`，切换 TUI import）

```ts
import { describe, expect, it } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { layerLogger } from '../src/logging/index.js'
import { McpConnection } from '../src/agent/mcp/mcp-client.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { ToolExecutor } from '../src/agent/tools/executor.js'

const log = layerLogger('test', 'test', 'basic')

async function setupMockMcp(): Promise<{ conn: McpConnection; close: () => Promise<void> }> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  const server = new McpServer({ name: 'mock-mcp', version: '1.0.0' })
  server.registerTool(
    'add',
    { description: '加法：a + b', inputSchema: { a: z.number(), b: z.number() } },
    async ({ a, b }) => ({ content: [{ type: 'text' as const, text: String(a + b) }] }),
  )
  await server.connect(serverT)
  const conn = new McpConnection({ name: 'mock', command: 'mock' }, log)
  await conn.connect(clientT)
  return {
    conn,
    close: async () => {
      await conn.close()
      await server.close()
    },
  }
}

describe('McpConnection', () => {
  it('列出外部 MCP 工具并注册到 registry（source=mcp），executor 调用返回结果', async () => {
    const { conn, close } = await setupMockMcp()
    const registry = new ToolRegistry()
    await conn.registerTo(registry, 'test-plugin', 'mock')
    expect(registry.get('add')?.definition.source).toBe('mcp')
    expect(registry.get('add')?.definition.pluginId).toBe('test-plugin')
    const executor = new ToolExecutor(registry, log)
    const r = await executor.call(
      'add',
      { a: 2, b: 3 },
      {
        requestId: 'r1',
        signal: new AbortController().signal,
      },
    )
    expect(r.content[0]).toEqual({ type: 'text', text: '5' })
    expect(r.isError).toBeFalsy()
    await close()
  })
})
```

- [ ] **Step 2: Install deps**

```bash
pnpm --filter @waw/tui add @modelcontextprotocol/sdk@^1.30.0 smol-toml@^1.8.0
pnpm --filter @waw/tui add -D zod@^4.4.3
```

- [ ] **Step 3: Run test to verify it fails**（模块不存在）

```bash
pnpm --filter @waw/tui test -- mcp-client.test.ts
```

Expected: FAIL（Cannot find module `../src/agent/mcp/mcp-client.js`）

- [ ] **Step 4: Fork implementation**

复制 `services/agent-service/src/business/mcp/mcp-client.ts` 到 `tui/src/agent/mcp/mcp-client.ts`，改三处：

1. `import type { Logger } from 'pino'` → `import { layerLogger } from '../../logging/index.js'` + `type Logger = ReturnType<typeof layerLogger>`（注：构造参数 `log: Logger` 保留，测试注入 `layerLogger(...)`）
2. `import { stripActionDescription } from '../tools/tool-action-description'` → `import { stripActionDescription } from '../tools/action-description.js'`（TUI 已有同签名函数）
3. `import type { ToolHandler, ToolRegistry } from '../tools/tool-registry'` → `'../tools/registry.js'`（TUI registry 的 `ToolHandler`/`ToolRegistry` 导出名相同）

复制 `services/agent-service/src/business/mcp/register-mcp.ts` 到 `tui/src/agent/mcp/register-mcp.ts`：同上替换 Logger 类型 + registry import 路径；保留 `connectMcpServer`/`registerMcpServers` 签名。

- [ ] **Step 5: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- mcp-client.test.ts
```

Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add tui/package.json pnpm-lock.yaml tui/src/agent/mcp tui/test/mcp-client.test.ts
git commit -m "feat(tui): fork MCP 客户端层（McpConnection/registerMcpServers）+ 依赖"
```

---

### Task 2: RunToolSurface 广告面 fork

**Files:**

- Create: `tui/src/agent/tools/tool-surface.ts`
- Test: `tui/test/tool-surface.test.ts`

**Interfaces:**

- Consumes: `ToolRegistry`、`BUILTIN_PLUGIN_ID`（`tools/builtin-ids.ts`）、`withActionDescription`（`tools/action-description.ts`）
- Produces:
  - `export const DEFAULT_TOOL_CATALOG_LIMIT = 40`
  - `export interface ToolUsageLookup { getUseCount(pluginId: string): number; listCachedBriefs?(): ToolBrief[] }`
  - `export interface ToolBrief { name: string; brief: string; pluginId?: string; pluginName?: string }`
  - `export function isBuiltinToolDef(d: ToolDefinition): boolean`
  - `export function definitionToOpenAiTool(d: ToolDefinition): OpenAiTool`
  - `export class RunToolSurface { constructor(registry: ToolRegistry, usage?: ToolUsageLookup); advertise(names: string[]): string[]; isAdvertised(name: string): boolean; isDisabled(name: string): boolean; disable(name: string): void; enable(names: string[]): string[]; enableAll(): string[]; statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] }; toOpenAiTools(): OpenAiTool[]; briefCatalog(limit?: number): ToolBrief[]; searchBriefs(q: string, limit?: number): ToolBrief[]; formatCatalogForPrompt(limit?: number): string; detailFor(name: string): { name: string; description?: string; pluginId?: string; pluginName?: string; inputSchema: ToolDefinition['inputSchema']; advertised: boolean } | null }`

- [ ] **Step 1: Write the failing test** `tui/test/tool-surface.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import type { ToolDefinition } from '@waw/shared-types'

function mk(name: string, source: 'builtin' | 'mcp', pluginId?: string): ToolDefinition {
  return {
    name,
    description: `${name} 描述`,
    inputSchema: { type: 'object', properties: {} },
    source,
    pluginId,
    pluginName: pluginId,
  }
}

describe('RunToolSurface', () => {
  it('builtin 始终可见；扩展工具需 advertise 后才进 toOpenAiTools', () => {
    const reg = new ToolRegistry()
    reg.register(mk('a::builtin', 'builtin'), async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register(mk('x::ext', 'mcp', 'p1'), async () => ({ content: [{ type: 'text', text: '' }] }))
    const surface = new RunToolSurface(reg)
    expect(surface.toOpenAiTools().map((t) => t.function.name)).toEqual(['a::builtin'])
    expect(surface.advertise(['x::ext'])).toEqual(['x::ext'])
    expect(
      surface
        .toOpenAiTools()
        .map((t) => t.function.name)
        .sort(),
    ).toEqual(['a::builtin', 'x::ext'])
  })

  it('disable 后工具从 toOpenAiTools 消失；enable 恢复；builtin 不可被 advertise 重复加入', () => {
    const reg = new ToolRegistry()
    reg.register(mk('a::builtin', 'builtin'), async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register(mk('x::ext', 'mcp', 'p1'), async () => ({ content: [{ type: 'text', text: '' }] }))
    const surface = new RunToolSurface(reg)
    surface.advertise(['x::ext'])
    surface.disable('x::ext')
    expect(surface.isDisabled('x::ext')).toBe(true)
    expect(surface.toOpenAiTools().map((t) => t.function.name)).toEqual(['a::builtin'])
    expect(surface.enable(['x::ext'])).toEqual(['x::ext'])
    expect(
      surface
        .toOpenAiTools()
        .map((t) => t.function.name)
        .sort(),
    ).toEqual(['a::builtin', 'x::ext'])
    expect(surface.advertise(['a::builtin', 'x::ext', 'nope'])).toEqual(['x::ext'])
  })

  it('briefCatalog/searchBriefs 只含非内置并 support useCount 降序；detailFor 拒绝 builtin', () => {
    const reg = new ToolRegistry()
    reg.register(mk('b::ext', 'mcp', 'p2'), async () => ({ content: [{ type: 'text', text: '' }] }))
    reg.register(mk('a::ext', 'mcp', 'p1'), async () => ({ content: [{ type: 'text', text: '' }] }))
    reg.register(mk('z::builtin', 'builtin'), async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    const usage = { getUseCount: (id: string) => (id === 'p1' ? 3 : 0) }
    const surface = new RunToolSurface(reg, usage)
    expect(surface.briefCatalog().map((b) => b.name)).toEqual(['a::ext', 'b::ext'])
    expect(
      surface
        .searchBriefs('ext', 20)
        .map((b) => b.name)
        .sort(),
    ).toEqual(['a::ext', 'b::ext'])
    expect(surface.searchBriefs('zzz')).toEqual([])
    expect(surface.detailFor('z::builtin')).toBeNull()
    expect(surface.detailFor('a::ext')?.advertised).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**（模块不存在）

```bash
pnpm --filter @waw/tui test -- tool-surface.test.ts
```

Expected: FAIL（Cannot find module）

- [ ] **Step 3: Fork implementation**

复制 `services/agent-service/src/business/tools/run-tool-surface.ts` → `tui/src/agent/tools/tool-surface.ts`，替换 import 路径：`./tool-registry` → `./registry.js`、`./tool-action-description` → `./action-description.js`、`../../shared/logger` → `../../logging/index.js`（layerLogger）。函数体不改（`isBuiltinToolDef`/`definitionToOpenAiTool`/`RunToolSurface`/`ToolBrief` 全部保留）。

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- tool-surface.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/tool-surface.ts tui/test/tool-surface.test.ts
git commit -m "feat(tui): RunToolSurface 广告面 fork（advertise/disable/目录/搜索）"
```

---

### Task 3: SessionToolDisableStore fork

**Files:**

- Create: `tui/src/agent/tools/session-tool-disables.ts`
- Test: `tui/test/session-tool-disables.test.ts`

**Interfaces:**

- Produces:
  - `export const READ_IMAGE_TOOL_NAME = 'workspace::read_image'`
  - `export const READ_IMAGE_ALIASES: Set<string>`
  - `export class SessionToolDisableStore { disable(sessionId: string, names: string[]): void; enable(sessionId: string, names: string[]): string[]; enableAll(sessionId: string): string[]; list(sessionId: string): string[]; isDisabled(sessionId: string, name: string): boolean; isReadImageDisabled(sessionId: string | undefined): boolean }`
  - `export function isReadImageToolName(name: string): boolean`

- [ ] **Step 1: Write the failing test** `tui/test/session-tool-disables.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import {
  SessionToolDisableStore,
  READ_IMAGE_ALIASES,
} from '../src/agent/tools/session-tool-disables.js'

describe('SessionToolDisableStore', () => {
  it('disable/enable/list 按会话隔离；enableAll 清空', () => {
    const s = new SessionToolDisableStore()
    s.disable('s1', ['a::t1'])
    s.disable('s2', ['b::t2'])
    expect(s.list('s1')).toEqual(['a::t1'])
    expect(s.list('s2')).toEqual(['b::t2'])
    expect(s.enable('s1', ['a::t1'])).toEqual(['a::t1'])
    expect(s.list('s1')).toEqual([])
    expect(s.enableAll('s2')).toEqual(['b::t2'])
    expect(s.list('s2')).toEqual([])
  })

  it('isDisabled 支持 read_image 全别名（含跨别名命中）', () => {
    const s = new SessionToolDisableStore()
    s.disable('s1', ['read_image'])
    for (const alias of READ_IMAGE_ALIASES) expect(s.isDisabled('s1', alias)).toBe(true)
    expect(s.isReadImageDisabled('s1')).toBe(true)
    expect(s.isReadImageDisabled('missing')).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- session-tool-disables.test.ts
```

- [ ] **Step 3: Fork implementation**

复制 `services/agent-service/src/business/tools/session-tool-disables.ts` → `tui/src/agent/tools/session-tool-disables.ts`，替换：`@Injectable`/`Injectable` import 删除、`import { layerLogger } from '../../shared/logger'` → `'../../logging/index.js'`。类与函数体原样。

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- session-tool-disables.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/session-tool-disables.ts tui/test/session-tool-disables.test.ts
git commit -m "feat(tui): SessionToolDisableStore fork（会话级禁用，read_image 别名）"
```

---

### Task 4: ToolContext.toolSurface + executor 执行门 + run 接线

**Files:**

- Modify: `tui/src/agent/tools/registry.ts`（`RunToolSurfaceLike` 接口 + `ToolContext.toolSurface` 字段）
- Modify: `tui/src/agent/tools/executor.ts`（isDisabled 门 + `lookupAfterEnsure` + `recordToolUse`/`noteExternalCallStart`/`noteExternalCallEnd`；构造第 3 参 `pluginHub?`）
- Modify: `tui/src/agent/runner.ts`（ToolContext 组装处传 `toolSurface`）
- Modify: `tui/src/agent/composition.ts`（新增 `toolDisables: SessionToolDisableStore` 字段——Task 3 类已就绪；pluginHub 字段留给 Task 12）
- Modify: `tui/src/state/run-controller.ts`（每 run 创建 `RunToolSurface(registry)` 无 usage、`tools: () => surface.toOpenAiTools()`、从 `composition.toolDisables` 重放、`buildSystemPrompt` 传 surface；`pluginHub` 升级与 `hub.dispose()` 留给 Task 12）
- Test: `tui/test/executor.test.ts`

**Interfaces:**

- Consumes: `RunToolSurface`（Task 2）、`SessionToolDisableStore`（Task 3）、`PluginHubLike`（本任务定义最小接口供 executor 注入；Task 7 的 `PluginHubService` 满足）

```ts
// registry.ts 新增（结构兼容，避免 registry→surface→registry 循环，与 web 同法）
export interface RunToolSurfaceLike {
  isDisabled(name: string): boolean
  isAdvertised(name: string): boolean
  disable(name: string): void
  enable(names: string[]): string[]
  enableAll(): string[]
  statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] }
  toOpenAiTools(): import('./registry.js').OpenAiTool[]
  searchBriefs(q: string, limit?: number): Array<{ name: string; brief: string; pluginId?: string; pluginName?: string }>
  detailFor(name: string): unknown
  advertise(names: string[]): string[]
}
// ToolContext 新增：
toolSurface?: RunToolSurfaceLike
```

- Produces: `ToolExecutor` 构造签名 `(registry: ToolRegistry, log: Logger, pluginHub?: { ensureToolAvailable(name: string): Promise<void>; noteExternalCallStart(pluginId?: string): void; noteExternalCallEnd(pluginId?: string): void; recordToolUse(pluginId?: string): void })`

- [ ] **Step 1: Write the failing test** `tui/test/executor.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { ToolExecutor } from '../src/agent/tools/executor.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'
import { layerLogger } from '../src/logging/index.js'

const log = layerLogger('test', 'test', 'basic')

describe('ToolExecutor 广告门', () => {
  it('surface isDisabled 的工具拒绝调用（isError）', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'x::t',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    const surface = new RunToolSurface(reg)
    surface.disable('x::t')
    const exec = new ToolExecutor(reg, log)
    const r = await exec.call(
      'x::t',
      {},
      { requestId: 'r1', signal: new AbortController().signal, toolSurface: surface },
    )
    expect(r.isError).toBe(true)
    expect(String((r.content[0] as { text: string }).text)).toContain('disabled')
  })

  it('未注册工具 lookupAfterEnsure：ensure 抛出则 not found；成功拉起后调用', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'p::t',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'mcp',
        pluginId: 'pl',
      },
      async () => ({ content: [{ type: 'text', text: 'live' }] }),
    )
    let ensured = 0
    const exec = new ToolExecutor(reg, log, {
      ensureToolAvailable: async (name) => {
        ensured++
        if (name === 'p::missing') throw new Error('no')
      },
      noteExternalCallStart: () => {},
      noteExternalCallEnd: () => {},
      recordToolUse: (id?: string) => {
        expect(id).toBe('pl')
      },
    })
    const ctx = { requestId: 'r1', signal: new AbortController().signal }
    const missing = await exec.call('p::missing', {}, ctx)
    expect(missing.isError).toBe(true)
    expect(ensured).toBe(1)
    const ok = await exec.call('p::t', {}, ctx)
    expect(ok.content[0]).toEqual({ type: 'text', text: 'live' })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- executor.test.ts
```

Expected: FAIL（`ToolContext` 无 `toolSurface` 类型；executor 无 ensure 逻辑）

- [ ] **Step 3: Modify implementations**

1. `registry.ts`：加 `RunToolSurfaceLike` 接口 + `ToolContext.toolSurface?: RunToolSurfaceLike`（放 `ToolContext` 内 `signal` 之后）。
2. `executor.ts`：改为与 web `services/agent-service/src/business/tools/tool-executor.ts:38-128` 同构：
   - 构造第 3 参 `private readonly pluginHub?: PluginHubLike`
   - `call()` 首行加 `if (ctx.toolSurface?.isDisabled(name)) return { content: [{ type: 'text', text: \`tool disabled for this run: ${name}\` }], isError: true }`
   - `const tool = this.registry.get(name) ?? (await this.lookupAfterEnsure(name))`
   - handler 调用外包 `this.pluginHub?.noteExternalCallStart(pluginId)` / `try {...} finally { this.pluginHub?.noteExternalCallEnd(pluginId) }`
   - 成功（`!result.isError`）后 `this.pluginHub?.recordToolUse(tool.definition.pluginId)`
   - 私有 `lookupAfterEnsure(name)`（`await pluginHub.ensureToolAvailable(name)` 成功后返回 `registry.get(name)`）
   - **不搬** code-guard-hooks（`runCodeGuardHooks`/`applyHookReports` 整段删除）
3. `runner.ts`：`runner.run` 的参数对象加 `toolSurface?: import('./tools/tool-surface.js').RunToolSurface`，生成 ToolContext 处（约 193-198 行 `{ requestId, signal, sandboxRoot, writableRoots }`）加 `toolSurface: params.toolSurface`；`resolveTools()` 保持现状（参数由 run-controller 传函数）。
4. `run-controller.ts`（`run()` 方法 161-171 一带）：
   - 每 run 开头（`sessionId` 确定后）：`const surface = new RunToolSurface(this.composition.registry)`（usage 缺省=null，Task 12 升级为传 `composition.pluginHub`）；从 store 重放：`for (const n of this.composition.toolDisables.list(sessionId)) surface.disable(n)`
   - `tools: () => surface.toOpenAiTools()`（替换原 `() => this.composition.registry.toOpenAiTools()`）
   - 把 `toolSurface: surface` 传入 `runner.run({...})`

- [ ] **Step 4: Run test to verify it passes** + 全量回归

```bash
pnpm --filter @waw/tui test -- executor.test.ts
pnpm --filter @waw/tui typecheck && pnpm --filter @waw/tui test
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/registry.ts tui/src/agent/tools/executor.ts tui/src/agent/runner.ts tui/src/state/run-controller.ts tui/test/executor.test.ts
git commit -m "feat(tui): executor 恢复执行门 + ToolContext.toolSurface + run 接线 surface"
```

---

### Task 5: plugin-hub-store fork（文件模式）

**Files:**

- Create: `tui/src/agent/plugin-hub/plugin-hub-store.ts`
- Test: `tui/test/plugin-hub-store.test.ts`

**Interfaces:**

- Consumes: `@waw/shared-types` 的 `PluginHubConfig`/`PluginKind`
- Produces:
  - `export interface StoredPluginHubEntry { id: string; kind: PluginKind; name: string; description?: string; config: PluginHubConfig; installedAt: string; updatedAt: string }`
  - `export class PluginHubStore { constructor(filePath: string); ready(): Promise<void>; load(): StoredPluginHubEntry[]; findById(id: string): StoredPluginHubEntry | undefined; findByName(name: string): StoredPluginHubEntry | undefined; upsert(entry: StoredPluginHubEntry): StoredPluginHubEntry; remove(id: string): boolean }`

- [ ] **Step 1: Write the failing test** `tui/test/plugin-hub-store.test.ts`

```ts
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PluginHubStore } from '../src/agent/plugin-hub/plugin-hub-store.js'
import type { StoredPluginHubEntry } from '../src/agent/plugin-hub/plugin-hub-store.js'

function entry(id: string, name: string): StoredPluginHubEntry {
  return {
    id,
    kind: 'mcp',
    name,
    config: { name, command: 'echo', args: ['-n', 'x'] },
    installedAt: '2026-09-08T00:00:00.000Z',
    updatedAt: '2026-09-08T00:00:00.000Z',
  }
}

describe('PluginHubStore（文件模式）', () => {
  it('upsert/remove/find 持久化到 JSON；重开实例可读回', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-plugins-'))
    const path = join(dir, 'plugins.json')
    const store = new PluginHubStore(path)
    store.upsert(entry('a', 'alpha'))
    store.upsert(entry('a', 'alpha2'))
    expect(store.findById('a')?.name).toBe('alpha2')
    const reloaded = new PluginHubStore(path)
    expect(reloaded.load().map((e) => e.name)).toEqual(['alpha2'])
    expect(reloaded.remove('a')).toBe(true)
    expect(reloaded.load()).toEqual([])
    rmSync(dir, { recursive: true, force: true })
  })

  it('损坏 JSON 回退空数组；重写格式为 { entries: [...] }', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-plugins-'))
    const path = join(dir, 'plugins.json')
    const fs = require('node:fs') as typeof import('node:fs')
    fs.writeFileSync(path, '{ not json', 'utf8')
    const store = new PluginHubStore(path)
    expect(store.load()).toEqual([])
    store.upsert(entry('b', 'beta'))
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    expect(raw.entries.map((e: { id: string }) => e.id)).toEqual(['b'])
    rmSync(dir, { recursive: true, force: true })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- plugin-hub-store.test.ts
```

- [ ] **Step 3: Fork implementation**

复制 `services/agent-service/src/business/plugin-hub/plugin-hub-store.ts` → `tui/src/agent/plugin-hub/plugin-hub-store.ts`，剪裁：

- 删除 `Prisma`/`PrismaService` import、`rowToEntry`、`usePrisma` 字段、`migrateFromFileIfNeeded`、`writeAllPrisma`、`persist` 的 Prisma 分支
- 简化：`constructor(private readonly filePath: string)`；`ready()` 恒 `this.cache = this.loadFile()`；`persist()` 恒 `saveFile()`
- `loadFile`/`saveFile`/`ensureCache`/`load`/`findById`/`findByName`/`upsert`/`remove` 原样（`{ entries: [...] }` 格式不变）
- `logger` 替换为 `layerLogger`

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- plugin-hub-store.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/plugin-hub/plugin-hub-store.ts tui/test/plugin-hub-store.test.ts
git commit -m "feat(tui): PluginHubStore fork 文件模式（剪 Prisma 双后端）"
```

---

### Task 6: import 层 fork（claude/codex/plugin 配置解析）

**Files:**

- Create: `tui/src/agent/plugin-hub/import/expand-env.ts`
- Create: `tui/src/agent/plugin-hub/import/normalize-mcp-entry.ts`
- Create: `tui/src/agent/plugin-hub/import/parse-claude-mcp.ts`
- Create: `tui/src/agent/plugin-hub/import/parse-codex-mcp.ts`
- Create: `tui/src/agent/plugin-hub/import/parse-plugin-import.ts`
- Test: `tui/test/plugin-hub-import.test.ts`

**Interfaces:**

- Consumes: `smol-toml` 的 `parse`（parse-codex-mcp）、`@waw/shared-types` 的 `PluginImportSource`
- Produces（与原 web 完全一致）：
  - `expandEnvTemplates(value: string, env?: NodeJS.ProcessEnv): string`
  - `expandEnvRecord(record: Record<string, string> | undefined, env?: NodeJS.ProcessEnv): Record<string, string>`
  - `type ParsedMcpCandidate` / `normalizeMcpServerEntry(...)`（原样保留）
  - `parseClaudeMcpConfig(input: string, ...): ParsedMcpCandidate[]`（原样签名）
  - `parseCodexMcpConfig(input: string, ...): ParsedMcpCandidate[]`
  - `interface ParseImportResult` / `parsePluginImportContent(content: string, source: PluginImportSource, env?: NodeJS.ProcessEnv): ParseImportResult`

- [ ] **Step 1: Write the failing test** `tui/test/plugin-hub-import.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { parseClaudeMcpConfig } from '../src/agent/plugin-hub/import/parse-claude-mcp.js'
import { parseCodexMcpConfig } from '../src/agent/plugin-hub/import/parse-codex-mcp.js'
import { parsePluginImportContent } from '../src/agent/plugin-hub/import/parse-plugin-import.js'
import { expandEnvTemplates } from '../src/agent/plugin-hub/import/expand-env.js'

describe('import 层', () => {
  it('expandEnvTemplates：${VAR} 替换 + 缺省空串', () => {
    expect(expandEnvTemplates('${HOME}/x', { HOME: '/home/u' })).toBe('/home/u/x')
    expect(expandEnvTemplates('a${NOPE}b', {})).toBe('ab')
  })

  it('parseClaudeMcpConfig：.mcp.json 形态 → candidates（含 command/args/env，env 展开）', () => {
    const json = JSON.stringify({
      mcpServers: {
        fs: {
          command: 'npx',
          args: ['@modelcontextprotocol/server-filesystem', '${PWD}'],
          env: { API: '${KEY}' },
        },
      },
    })
    const ret = parseClaudeMcpConfig(json, { PWD: '/ws', KEY: 'k1' } as NodeJS.ProcessEnv)
    expect(ret).not.toBeNull()
    expect(ret![0]).toMatchObject({
      name: 'fs',
      command: 'npx',
      args: ['@modelcontextprotocol/server-filesystem', '/ws'],
      env: { API: 'k1' },
    })
  })

  it('parseCodexMcpConfig：TOML 形态；非法 TOML 返回 null', () => {
    const toml = `[mcp_servers.tools]\ncommand = "python"\nargs = ["-m", "mcp_server"]\n`
    const ret = parseCodexMcpConfig(toml, {})
    expect(ret![0]).toMatchObject({ name: 'tools', command: 'python', args: ['-m', 'mcp_server'] })
    expect(parseCodexMcpConfig('not = toml [', {})).toBeNull()
  })

  it('parsePluginImportContent：source 分派返回 candidates；非法内容 throw', () => {
    const claude = parsePluginImportContent(
      JSON.stringify({ mcpServers: { a: { command: 'x' } } }),
      'claude',
      {},
    )
    expect(claude.detectedSource).toBe('claude')
    expect(claude.candidates).toHaveLength(1)
    expect(() => parsePluginImportContent('{ broken', 'claude', {})).toThrow()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- plugin-hub-import.test.ts
```

- [ ] **Step 3: Fork implementations**

逐个复制 `services/agent-service/src/business/plugin-hub/import/*.ts` → `tui/src/agent/plugin-hub/import/`，仅替换 `import { layerLogger } from '../../../shared/logger'` → `'../../../logging/index.js'`（相对路径：`plugin-hub/import/` 到 `agent/logging` 是 `../../logging/index.js`——按实际层级：`src/agent/plugin-hub/import/expand-env.ts` → `src/agent/logging/index.js` 为 `../../logging/index.js`）。导出名/逻辑零改动（parse-claude/parse-codex/parse-plugin-import/normalize/expand-env 全保留）。

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- plugin-hub-import.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/plugin-hub/import tui/test/plugin-hub-import.test.ts
git commit -m "feat(tui): MCP 配置导入层 fork（claude json/codex toml/plugin import）"
```

---

### Task 7: PluginHub service fork（剪裁版）

**Files:**

- Create: `tui/src/agent/plugin-hub/plugin-runtime-lifecycle.ts`
- Create: `tui/src/agent/plugin-hub/plugin-load-slots.ts`
- Create: `tui/src/agent/plugin-hub/plugin-ref-resolver.ts`
- Create: `tui/src/agent/plugin-hub/plugin-hub.ts`
- Test: `tui/test/plugin-hub.test.ts`

**Interfaces:**

- Consumes: `PluginHubStore`（Task 5）、`McpConnection`/`connectMcpServer`（Task 1）、`ToolRegistry`、`isBuiltinToolDef`（Task 2）
- Produces:

```ts
export class PluginHubService {
  constructor(
    registry: ToolRegistry,
    store: PluginHubStore,
    opts: {
      installDir: string
      log: Logger
      /** 测试注入：默认 connectMcpServer（StdioClientTransport 拉起） */
      connectFn?: (
        registry: ToolRegistry,
        cfg: McpServerConfig,
        pluginId: string,
        log: Logger,
      ) => Promise<McpConnection>
    },
  )
  async bootstrap(envMcpServers: McpServerConfig[]): Promise<void>
  getUseCount(id: string): number
  recordToolUse(pluginId: string | undefined): void
  noteExternalCallStart(pluginId: string | undefined): void
  noteExternalCallEnd(pluginId: string | undefined): void
  listCachedBriefs(): Array<{ name: string; brief: string; pluginId?: string; pluginName?: string }>
  list(): PluginHubEntry[]
  get(id: string): PluginHubEntry | undefined
  isLoaded(id: string): boolean
  async ensureToolAvailable(toolName: string): Promise<void>
  async ensurePluginLive(id: string): Promise<void>
  async loadPlugin(id: string): Promise<{ entry: PluginHubEntry; evicted?: string }>
  async unloadPlugin(id: string): Promise<void>
  async installLocalDir(dir: string, opts?: { name?: string }): Promise<PluginHubEntry>
  async importFromConfig(body: ImportPluginsRequest): Promise<ImportPluginsResult>
  async retryFailedLoads(): Promise<{ retried: string[]; recovered: string[] }>
  async reapIdle(): Promise<string[]>
  dispose(): Promise<void>
}
```

（`PluginHubEntry`/`ImportPluginsRequest`/`ImportPluginsResult` 来自 `@waw/shared-types`，只读复用。）

- [ ] **Step 1: Write the failing test** `tui/test/plugin-hub.test.ts`（用注入 `connectFn` 的假 MCP 连接，避免真拉进程）

```ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { PluginHubService } from '../src/agent/plugin-hub/plugin-hub.js'
import { PluginHubStore } from '../src/agent/plugin-hub/plugin-hub-store.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import type { McpConnection, McpServerConfig } from '../src/agent/mcp/mcp-client.js'
import { layerLogger } from '../src/logging/index.js'

const log = layerLogger('test', 'test', 'basic')

async function fakeConn(
  reg: ToolRegistry,
  cfg: McpServerConfig,
  pluginId: string,
): Promise<McpConnection> {
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  const server = new McpServer({ name: cfg.name, version: '1.0.0' })
  server.registerTool(
    'greet',
    { description: 'greet', inputSchema: { name: z.string() } },
    async ({ name }) => ({ content: [{ type: 'text' as const, text: `hi ${name}` }] }),
  )
  await server.connect(serverT)
  const { McpConnection } = await import('../src/agent/mcp/mcp-client.js')
  const conn = new McpConnection(cfg, log)
  await conn.connect(clientT)
  await conn.registerTo(reg, pluginId, cfg.name)
  return conn
}

describe('PluginHubService', () => {
  it('installLocalDir → 元数据入 store；loadPlugin 拉起连接并注册工具；unload 级联卸载；useCount 累加', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-hub-'))
    const store = new PluginHubStore(join(dir, 'plugins.json'))
    const registry = new ToolRegistry()
    const hub = new PluginHubService(registry, store, {
      installDir: join(dir, 'p'),
      log,
      connectFn: fakeConn,
    })
    const entry = await hub.installLocalDir(dir, { name: 'demo' })
    expect(entry.id).toBeTruthy()
    expect(store.findById(entry.id)?.name).toBe('demo')
    const loaded = await hub.loadPlugin(entry.id)
    expect(loaded.entry.status).toBe('connected')
    expect(registry.get('greet')).toBeDefined()
    hub.recordToolUse(entry.id)
    expect(hub.getUseCount(entry.id)).toBe(1)
    await hub.unloadPlugin(entry.id)
    expect(registry.get('greet')).toBeUndefined()
    expect(hub.isLoaded(entry.id)).toBe(false)
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  it('ensureToolAvailable 未找到工具抛错；reapIdle 空跑返回 []', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-hub-'))
    const store = new PluginHubStore(join(dir, 'plugins.json'))
    const registry = new ToolRegistry()
    const hub = new PluginHubService(registry, store, {
      installDir: join(dir, 'p'),
      log,
      connectFn: fakeConn,
    })
    await expect(hub.ensureToolAvailable('nope::nope')).rejects.toThrow()
    expect(await hub.reapIdle()).toEqual([])
    await hub.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- plugin-hub.test.ts
```

- [ ] **Step 3: Fork implementations**

1. `plugin-runtime-lifecycle.ts`：复制原样，仅换 logger/常量（`DEFAULT_PLUGIN_IDLE_TTL_MS`/`DEFAULT_PLUGIN_IDLE_CHECK_MS`/`pluginIdleTtlMs()`/`pluginIdleCheckMs()` 保留）。
2. `plugin-load-slots.ts`：复制原样（`PluginSlotStore`/`getMaxLoadedPlugins`/`emptySlotState`/`bumpUsage`/`selectDefaultLoadedIds`）。
3. `plugin-ref-resolver.ts`：复制后**剪除 npm 解析分支**——保留 `LOCAL_INSTALL_PENDING_COMMAND`、`resolvePluginRef` 的本地目录分支（ref 形如 `./dir` / `C:\dir` 或已安装 id）、`mergeMcpEnv`；删除 `searchNpmPackages` 相关 import 与所有 npm/网络解析代码（`ResolvePluginRefResult` 只保留 `{ kind: 'local' | 'pending' | 'missing', source: string }` 形态；凡运行期访问网络的函数整体删除，不保留调用点）。
4. `plugin-hub.ts`：从 `services/agent-service/src/business/plugin-hub/plugin-hub.service.ts` 复制后剪裁：
   - 删 `@Injectable/@Optional`、`Optional` import
   - 删 `code-guard-hooks` import 与 `HOOK_*` 常量、`plugin-event-bus` 调用（`emitPluginsUpdated` 改 `log.info` 打点）
   - **安装面只保留本地路径**：`installLocalDir(dir, opts)`（cpSync 目录 + 解析目录内 `plugin.json`/`mcp.json` 元数据）与 `importFromConfig(body)`（配置导入→ upsert 元数据）；**删除** `install`(npm)/`installFromRef`/`agentInstall`/`update`（更新留待后续）/`searchRef`/`installHostDir`（若与原 installLocalDir 重叠则二选一保留 installLocalDir）
   - `kind === 'skill'` 路径：数据可存入，load 时返回错误提示「TUI v1 不支持 skill 插件」
   - 构造参数变为 `(registry, store, opts)`，`connectFn` 缺省 `connectMcpServer`
   - `recordToolUse`/`noteExternalCallStart/End`/`getUseCount`/`listCachedBriefs`/`list`/`get`/`isLoaded`/`ensureToolAvailable`/`ensurePluginLive`/`loadPlugin`/`unloadPlugin`/`reapIdle`/`retryFailedLoads`/`bootstrap`/`dispose` 保留原逻辑；`dispose` 遍历连接 close；`reapIdle` 保留（惰性回收：`ensureToolAvailable` 时检查 `lastUsedAt` 超 TTL 先关再按需拉起，web 原逻辑不变）

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- plugin-hub.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/plugin-hub tui/test/plugin-hub.test.ts
git commit -m "feat(tui): PluginHubService 剪裁版 fork（生命周期/安装/导入/useCount）"
```

---

### Task 8: tool::search + tool::load

**Files:**

- Create: `tui/src/agent/tools/tool-search.tool.ts`
- Create: `tui/src/agent/tools/tool-load.tool.ts`
- Test: `tui/test/tool-search-load.test.ts`

**Interfaces:**

- Produces（与 web 源一致；web 的 search-tools.tool.ts 无 register 函数，TUI 同）:
  - `tool-search.tool.ts`: `export const searchToolsTool: ToolDefinition`（name `tool::search`，properties `q: string` required）、`export function createSearchToolsHandler(registry: ToolRegistry): ToolHandler`
  - `tool-load.tool.ts`: `export const loadToolsTool: ToolDefinition`（name `tool::load`，properties `names: string[]` required）、`export function createLoadToolsHandler(registry: ToolRegistry, hub: PluginHubService): ToolHandler`、`export function registerLoadToolsTool(registry: ToolRegistry, hub: PluginHubService): void`

- [ ] **Step 1: Write the failing test** `tui/test/tool-search-load.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { createSearchToolsHandler } from '../src/agent/tools/tool-search.tool.js'
import { createLoadToolsHandler } from '../src/agent/tools/tool-load.tool.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'

const def = { description: 'd', inputSchema: { type: 'object', properties: {} } as const }

describe('tool::search / tool::load', () => {
  it('search：空 q 报错；命中非内置简要；builtin 不含', async () => {
    const reg = new ToolRegistry()
    reg.register({ name: 'p::a', source: 'mcp', pluginId: 'pl', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register({ name: 'a::builtin', source: 'builtin', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    const surface = new RunToolSurface(reg)
    const h = createSearchToolsHandler(reg)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      toolSurface: surface,
    } as never
    const empty = await h({ q: '' }, ctx)
    expect(empty.isError).toBe(true)
    const hits = await h({ q: 'p::a' }, ctx)
    expect(JSON.stringify(hits.content)).toContain('p::a')
    expect(JSON.stringify(hits.content)).not.toContain('a::builtin')
  })

  it('load：builtin 拒绝；扩展工具 advertise 成功且 detailFor 返回 advertised=true', async () => {
    const reg = new ToolRegistry()
    reg.register({ name: 'p::a', source: 'mcp', pluginId: 'pl', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register({ name: 'a::builtin', source: 'builtin', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    const surface = new RunToolSurface(reg)
    const hub = {
      ensureToolAvailable: async (n: string) => {
        if (n === 'p::a') return
      },
    } as never
    const h = createLoadToolsHandler(reg, hub)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      toolSurface: surface,
    } as never
    const builtin = await h({ names: ['a::builtin'] }, ctx)
    expect(String((builtin.content[0] as { text: string }).text)).toContain('内置工具')
    const ok = await h({ names: ['p::a'] }, ctx)
    expect(surface.isAdvertised('p::a')).toBe(true)
    expect(JSON.stringify(ok.content)).toContain('"advertised": true')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- tool-search-load.test.ts
```

- [ ] **Step 3: Fork implementations**

1. `tool-search.tool.ts`：复制 `search-tools.tool.ts`；`searchBriefs` 经 `ctx.toolSurface`（**无 surface 时**降级：`registry.list().filter(d => !isBuiltinToolDef(d))` 映射 brief——照 web `createSearchToolsHandler` 的 fallback 分支），import 路径 TUI 化。
2. `tool-load.tool.ts`：复制 `load-tools.tool.ts`；保持 `hub.ensureToolAvailable(name)` → `ctx.toolSurface.advertise([name])` → `detailFor` 返回；builtin 拒绝文案保留"内置工具始终可用，不可 load"；`registerLoadToolsTool(registry, hub)` 签名保留。

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- tool-search-load.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/tool-search.tool.ts tui/src/agent/tools/tool-load.tool.ts tui/test/tool-search-load.test.ts
git commit -m "feat(tui): tool::search/tool::load 工具（广告面绑定入口）"
```

---

### Task 9: shell::register/disable/enable/list

**Files:**

- Create: `tui/src/agent/tools/tool-management.tools.ts`
- Test: `tui/test/tool-management.test.ts`

**Interfaces:**

- Produces:
  - `export const PROTECTED_TOOL_NAMES: Set<string>`（= web 名单去掉 `ui::present` + 加 `plugin::list` `plugin::configure` `plugin::reload` `plugin::uninstall` `plugin::import`）
  - `export function registerToolManagementTools(registry: ToolRegistry, surface: RunToolSurface, defaultCwd: string, disableStore?: SessionToolDisableStore): void`（TUI 定稿签名：surface/store/defaultCwd 作显式参数传入，替换 web 的 `init` 对象；内部逻辑照 web：`ctx.toolSurface?.disable` 与 `ctx.sessionId` 双写、`resolveDisableName`、`PROTECTED_TOOL_NAMES` 跳过）
  - 工具定义：`registerToolTool`（`shell::register`）/`disableToolsTool`（`shell::disable`）/`enableToolsTool`（`shell::enable`）/`listRunToolsTool`（`shell::list`）

- [ ] **Step 1: Write the failing test** `tui/test/tool-management.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import {
  registerToolManagementTools,
  PROTECTED_TOOL_NAMES,
} from '../src/agent/tools/tool-management.tools.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { SessionToolDisableStore } from '../src/agent/tools/session-tool-disables.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'

describe('tool-management 工具', () => {
  it('disable 双写 surface + store；保护名单跳过；list 三态', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'x::t',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'mcp',
        pluginId: 'pl',
      },
      async () => ({ content: [{ type: 'text', text: '' }] }),
    )
    reg.register(
      {
        name: 'tool::search',
        description: 'd',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
      },
      async () => ({ content: [{ type: 'text', text: '' }] }),
    )
    const surface = new RunToolSurface(reg)
    surface.advertise(['x::t'])
    const store = new SessionToolDisableStore()
    registerToolManagementTools(reg, surface, '/ws', store)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      sessionId: 's1',
      toolSurface: surface,
    } as never
    const disable = reg.get('shell::disable')
    const r = await disable!.handler({ names: ['x::t', 'tool::search'] }, ctx)
    expect(JSON.stringify(r.content)).toContain('"skipped"')
    expect(JSON.stringify(r.content)).toContain('protected')
    expect(surface.isDisabled('x::t')).toBe(true)
    expect(store.list('s1')).toEqual(['x::t'])
    const list = reg.get('shell::list')
    const snap = await list!.handler({}, ctx)
    expect(JSON.stringify(snap.content)).toContain('"disabled"')
  })

  it('register 模板工具注册并自动 advertise；enableAll 恢复', async () => {
    const reg = new ToolRegistry()
    const surface = new RunToolSurface(reg)
    registerToolManagementTools(reg, surface, '/ws', undefined)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      toolSurface: surface,
    } as never
    const regTool = reg.get('shell::register')
    const r = await regTool!.handler(
      { name: 'greet', description: 'say hi', commandTemplate: 'echo {{who}}' },
      ctx,
    )
    expect(JSON.stringify(r.content)).toContain('greet')
    expect(reg.get('greet')).toBeDefined()
    expect(surface.isAdvertised('greet')).toBe(true)
    await reg.get('shell::disable')!.handler({ names: ['greet'] }, ctx)
    expect(surface.isDisabled('greet')).toBe(true)
    await reg.get('shell::enable')!.handler({}, ctx)
    expect(surface.isDisabled('greet')).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- tool-management.test.ts
```

- [ ] **Step 3: Fork implementation**

复制 `services/agent-service/src/business/tools/tool-management.tools.ts` → `tui/src/agent/tools/tool-management.tools.ts`，剪裁：

- 删 `WorkspaceSettingsService`/`SshRemoteService`/`run-command-in-context` import（`buildProxyEnv`/`runCommandInToolContext` 不搬）；register 模板工具的执行改用 TUI `runShell`（`import { runShell, shellQuote } from '../run-shell.js'`，`defaultCwd` 参数传入）
- `PROTECTED_TOOL_NAMES`：删除 `'ui::present'`，追加 5 个 `plugin::*`
- `registerToolManagementTools(registry, surface, defaultCwd, disableStore?)`：内部 `register` 时 handler 从 `ctx.toolSurface` 取 surface（web 是 `init.surface`，TUI 直接使用参数；保留 `ctx.sessionId` 双写逻辑）
- `resolveDisableName`/`collectNames`/`textResult`/`sanitizeToolName`/`applyTemplate` 原样

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- tool-management.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/tool-management.tools.ts tui/test/tool-management.test.ts
git commit -m "feat(tui): shell::register/disable/enable/list（元工具保护 + 双写禁用）"
```

---

### Task 10: plugin::* 生命周期工具

**Files:**

- Create: `tui/src/agent/tools/plugin-lifecycle.tools.ts`
- Create: `tui/src/agent/tools/plugin-import.tool.ts`
- Test: `tui/test/plugin-tools.test.ts`

**Interfaces:**

- Produces: `registerPluginLifecycleTools(registry: ToolRegistry, hub: PluginHubService): void`（内部注册 `plugin::list`/`plugin::configure`/`plugin::reload`/`plugin::uninstall`）、`registerImportPluginsTool(registry: ToolRegistry, hub: PluginHubService): void`（`plugin::import`）

- [ ] **Step 1: Write the failing test** `tui/test/plugin-tools.test.ts`（hub 用轻量 fake 满足接口）

```ts
import { describe, expect, it } from 'vitest'
import { registerPluginLifecycleTools } from '../src/agent/tools/plugin-lifecycle.tools.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'

describe('plugin::* 工具', () => {
  it('list/reload/uninstall 调 hub 并回 JSON；GET 空 id 报错', async () => {
    const reg = new ToolRegistry()
    const calls: string[] = []
    const hub = {
      list: () => [{ id: 'a', name: 'demo', kind: 'mcp' }],
      get: (id: string) => ({ id, name: 'demo', kind: 'mcp' }),
      unloadPlugin: async (id: string) => {
        calls.push(`unload:${id}`)
      },
      importFromConfig: async () => ({ parsed: [], failed: [] }),
      loadPlugin: async (id: string) => ({ entry: { id, status: 'connected' } }),
      // configure/reload 由 hub 原方法支撑
    } as never
    registerPluginLifecycleTools(reg, hub)
    const ctx = { requestId: 'r', signal: new AbortController().signal } as never
    const list = await reg.get('plugin::list')!.handler({}, ctx)
    expect(JSON.stringify(list.content)).toContain('"demo"')
    const rm = await reg.get('plugin::uninstall')!.handler({ id: 'a' }, ctx)
    expect(JSON.stringify(rm.content)).toContain('"removed"')
    const cfg = await reg.get('plugin::configure')!.handler({ id: '' }, ctx)
    expect(cfg.isError).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- plugin-tools.test.ts
```

- [ ] **Step 3: Fork implementations**

1. `plugin-lifecycle.tools.ts`：复制 `plugin-lifecycle.tools.ts`，剪 `SkillHub`/`workspace-settings` 等旁支；`createListPluginsHandler`/`createConfigurePluginHandler`/`createReloadPluginHandler`/`createUninstallPluginHandler` + `registerPluginLifecycleTools(registry, hub)` 保留（configure 对 mcp 类插件 = 更新 env/args 后 reload？以 web 原实现为准，只剪 skill 分支）。
2. `plugin-import.tool.ts`：复制 `import-plugins.tool.ts`；`createImportPluginsHandler(hub)` + `registerImportPluginsTool(registry, hub)` 保留。

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- plugin-tools.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/plugin-lifecycle.tools.ts tui/src/agent/tools/plugin-import.tool.ts tui/test/plugin-tools.test.ts
git commit -m "feat(tui): plugin::list/configure/reload/uninstall/import 工具"
```

---

### Task 11: 增量内置工具（web-search / http-fetch / calc / now）

**Files:**

- Create: `tui/src/agent/tools/web-search.tool.ts`
- Create: `tui/src/agent/tools/http-fetch.tool.ts`
- Create: `tui/src/agent/tools/calculator.tool.ts`
- Create: `tui/src/agent/tools/datetime.tool.ts`
- Test: `tui/test/builtin-extra.test.ts`

**Interfaces:**

- Produces（与 web 源同签名；工具名 `web::search`/`web::fetch`/`misc::calc`/`misc::now`，均 `source: 'builtin'`）:
  - `web-search.tool.ts`: `export function searxngBaseUrl(): string`、`export const webSearchTool: ToolDefinition`、`export const webSearchHandler: ToolHandler`（内部调 `searchSearxng`）、`export async function searchSearxng(query: string, opts: { limit?: number; language?: string; fetchImpl?: typeof fetch; baseUrl?: string } = {}): Promise<WebSearchResponse>`（**fetch 注入点在 searchSearxng**，非 handler 第三参）
  - `http-fetch.tool.ts`: `export const httpFetchTool: ToolDefinition`、`export const httpFetchHandler: ToolHandler`（内部 import TUI `runShell`/`shellQuote` from `../run-shell.js`；无注入参数——测试用 `vi.mock`）
  - `calculator.tool.ts`: `export const calculatorTool: ToolDefinition`（inputSchema `{ a: number; op: 'add'|'sub'|'mul'|'div'; b: number }` 全 required）、`export const calculatorHandler: ToolHandler`
  - `datetime.tool.ts`: `export const datetimeTool: ToolDefinition`、`export const datetimeHandler: ToolHandler`

- [ ] **Step 1: Write the failing test** `tui/test/builtin-extra.test.ts`

```ts
import { describe, expect, it, vi } from 'vitest'
import { searchSearxng, webSearchHandler } from '../src/agent/tools/web-search.tool.js'
import { httpFetchHandler } from '../src/agent/tools/http-fetch.tool.js'
import { calculatorHandler } from '../src/agent/tools/calculator.tool.js'
import { datetimeHandler } from '../src/agent/tools/datetime.tool.js'

vi.mock('../src/agent/run-shell.js', () => ({
  runShell: vi.fn(
    async (opts: {
      command: string
      timeoutMs?: number
      signal?: AbortSignal
      maxOutputBytes?: number
    }) => ({
      stdout: `\n__HTTP_STATUS__:200\nhello`,
      stderr: '',
      exitCode: 0,
      timedOut: false,
      truncated: false,
      calledWith: opts,
    }),
  ),
  shellQuote: (s: string) => `'${s.replace(/'/g, `'\\''`)}'`,
}))

describe('增量内置工具', () => {
  it('web::search：searchSearxng 注入 fetchImpl；handler 空 query 报错', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ results: [{ title: 'T', url: 'https://e', content: 'c' }] }),
    }))
    const r = await searchSearxng('x', { fetchImpl, baseUrl: 'http://s' })
    expect(r.count).toBe(1)
    expect(r.results[0].title).toBe('T')
    const h = await webSearchHandler({ query: '' }, {
      requestId: 'r',
      signal: new AbortController().signal,
    } as never)
    expect(h.isError).toBe(true)
  })

  it('web::fetch：经 runShell 调 curl，解析 __HTTP_STATUS__ 标记', async () => {
    const { runShell } = await import('../src/agent/run-shell.js')
    const r = await httpFetchHandler({ url: 'https://example.com' }, {
      requestId: 'r',
      signal: new AbortController().signal,
    } as never)
    expect(r.isError).toBeUndefined()
    const text = JSON.stringify(r.content)
    expect(text).toContain('hello')
    expect(text).toContain('200')
    expect(runShell).toHaveBeenCalledTimes(1)
  })

  it('misc::calc / misc::now 返回结果', async () => {
    const calc = await calculatorHandler({ a: 1, op: 'add', b: 2 }, {
      requestId: 'r',
      signal: new AbortController().signal,
    } as never)
    expect(JSON.stringify(calc.content)).toContain('3')
    const now = await datetimeHandler({}, {
      requestId: 'r',
      signal: new AbortController().signal,
    } as never)
    expect(JSON.stringify(now.content)).toContain(new Date().getFullYear().toString())
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- builtin-extra.test.ts
```

- [ ] **Step 3: Fork implementations**

1. `web-search.tool.ts`：复制 `web-search.tool.ts`，import 路径 TUI 化（`layerLogger`）、`fetch` 可注入保留（handlers 接受 `opts?: { fetchImpl?: typeof fetch; baseUrl?: string }`——web 是 `webSearchHandler(args, ctx, opts?)` 形态，以源为准）；`SEARXNG_URL` env 读取不变。
2. `http-fetch.tool.ts`：复制 `http-fetch.tool.ts`；**移除** `cgroupPath`/`systemdSlice` 两参（`runShell` 调用只传 TUI `RunShellOptions` 已有的 `{ command, signal, timeoutMs, maxOutputBytes }`——见 `run-shell.ts:11`）；`runShell`/`shellQuote` 改从 `'../run-shell.js'` import；`STATUS_MARK` 解析逻辑保留；导出保持 `httpFetchTool`/`httpFetchHandler`（测试经 `vi.mock` 注入 runShell，无 factory）。
3. `calculator.tool.ts`/`datetime.tool.ts`：复制原样，import 路径 TUI 化（零依赖，仅 logger）。

- [ ] **Step 4: Run test to verify it passes**

```bash
pnpm --filter @waw/tui test -- builtin-extra.test.ts
pnpm --filter @waw/tui typecheck
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/tools/web-search.tool.ts tui/src/agent/tools/http-fetch.tool.ts tui/src/agent/tools/calculator.tool.ts tui/src/agent/tools/datetime.tool.ts tui/test/builtin-extra.test.ts
git commit -m "feat(tui): 增量内置工具（web::search/web::fetch/misc::calc/misc::now）"
```

---

### Task 12: composition 装配 + 21 工具冒烟 + docs 同步

**Files:**

- Modify: `tui/src/agent/composition.ts`
- Modify: `tui/src/config/env.ts`（`plugins` 配置段读取——若 config 类型在 `config/env.ts`；否则 `tui/src/config/` 下对应文件）
- Modify: `tui/src/agent/tools/apply-patch.tool.ts`（确认与 registry 接口匹配；不变则仅接线）
- Modify: `docs/tui.md`（内置工具面表 + 插件接口段 + 已知边界「工具面仅 shell/fs/ask_human」更新）
- Test: `tui/test/composition.test.ts`

**Interfaces:**

- Produces:
  - `createComposition()` 返回对象新增：`pluginHub: PluginHubService | null`、`toolSurface: RunToolSurface`（供 run-controller 每 run 建新 surface 的工厂/或直接由 composition 暴露 hub+store 访问器）、`toolDisables: SessionToolDisableStore`
  - `AgentComposition` 接口同步扩展

- [ ] **Step 1: Write the failing test** `tui/test/composition.test.ts`

```ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createComposition } from '../src/agent/composition.js'

describe('composition 装配冒烟', () => {
  it('createComposition 后 registry.list() 恰为 21 个内置/元工具；hub/store 挂好', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wah-comp-'))
    // 注：config 段通过 opts 注入环境变量隔离 ~/.waw/tui 真实文件
    const comp = createComposition({
      workspaceRoot: dir,
      env: { WAW_TUI_HOME: dir } as NodeJS.ProcessEnv,
    })
    const names = comp.registry.list().map((d) => d.name)
    expect(names).toContain('shell::exec')
    expect(names).toContain('cmd::apply_patch')
    expect(names).toContain('tool::search')
    expect(names).toContain('tool::load')
    expect(names).toContain('shell::register')
    expect(names).toContain('shell::disable')
    expect(names).toContain('shell::enable')
    expect(names).toContain('shell::list')
    expect(names).toContain('plugin::list')
    expect(names).toContain('plugin::configure')
    expect(names).toContain('plugin::reload')
    expect(names).toContain('plugin::uninstall')
    expect(names).toContain('plugin::import')
    expect(names).toContain('web::search')
    expect(names).toContain('web::fetch')
    expect(names).toContain('misc::calc')
    expect(names).toContain('misc::now')
    // 21 工具清单：5 基础 + 5 增量 + 6 元 + 5 插件生命周期
    expect(comp.registry.list().length).toBe(21)
    expect(comp.pluginHub).not.toBeNull()
    expect(comp.toolSurface).toBeDefined()
    rmSync(dir, { recursive: true, force: true })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
pnpm --filter @waw/tui test -- composition.test.ts
```

- [ ] **Step 3: Implement assembly**

1. `composition.ts`：新增 imports（surface/hub/store/tools）；`createComposition` 内：
   - 读 config 的 `plugins` 段（经 opts/config 传入）
   - `const toolDisables = new SessionToolDisableStore()`；`const store = new PluginHubStore(plugins.storePath)`；`const hub = new PluginHubService(registry, store, { installDir: plugins.installDir, log })`（可 `null` 当无 plugins 配置？——**默认创建**：storePath 默认 `~/.waw/tui/plugins.json`、installDir 默认 `~/.waw/tui/plugins`）
   - `const surface = new RunToolSurface(registry, hub)`（hub 实现 `ToolUsageLookup`）
   - 注册顺序：builtin（shell/fs/echo/ask_human + apply-patch 接线 `registerApplyPatchTool(registry, workspaceRoot)` + 新增 `registry.register(webSearchTool, webSearchHandler)` / `registry.register(httpFetchTool, httpFetchHandler)` / `registry.register(calculatorTool, calculatorHandler)` / `registry.register(datetimeTool, datetimeHandler)`——Task 11 产物无 register 包装，与 web 源一致）→ 元工具（`registerLoadToolsTool(registry, hub)`/`registerToolManagementTools(registry, surface, workspaceRoot, toolDisables)`/`registerPluginLifecycleTools(registry, hub)`/`registerImportPluginsTool(registry, hub)`；tool::search 用 `registry.register(searchToolsTool, createSearchToolsHandler(registry))`）→ `hub.bootstrap(config.plugins.envMcpServers)`（fire-and-forget 或 await——bootstrap 只检查不拉起）
   - 返回对象补 `pluginHub`/`toolSurface`/`toolDisables`
2. `config/env.ts`（或 config 类型文件）：`TuiConfig` 加 `plugins?: { storePath?: string; installDir?: string; autoLoad?: string[]; envMcpServers?: unknown[] }`，读取 `~/.waw/tui/config.json` 的 `plugins` 段（默认值语义：storePath 缺省 `~/.waw/tui/plugins.json`、installDir 缺省 `~/.waw/tui/plugins`——用 `homedir()` 展开 `~`）
3. `apply-patch.tool.ts`：确认 `registerApplyPatchTool(registry, globalRoot)` 与 TUI registry 兼容（`ToolDefinition.source: 'builtin'`、`pluginId: BUILTIN_PLUGIN_ID`）；不兼容则最小适配（`inputSchema` 已有；`patch` 参数带 `maxOutputBytes` 防护已含）
4. `docs/tui.md`：更新「内置工具面（v1）」表（21 工具）、「插件接口 = ToolRegistry」段改为「RunToolSurface 广告面 + PluginHubService」，更新「已知边界」第 1 条（工具面已含 21 个；market/npm 安装、skill 仍不支持）
5. `run-controller.ts`：`surface` 创建改用 composition 暴露的工厂（Task 4 已接线——复核 `new RunToolSurface(composition.registry, composition.pluginHub)` 位置与 `composition.toolDisables`）
6. **退出收尾**：`run-controller.shutdown()`（`run-controller.ts:136`）末尾补 `await this.composition.pluginHub?.dispose()`（关全部 stdio 子进程，spec ③ 数据流第 5 点）——`shutdown()` 若为同步签名则在其内部 fire-and-forget `void ...dispose()` 或改为 async（以 TUI 现有调用方为准：`cli.ts` 退出路径调 `controller.shutdown()` 后 `process.exit(0)`，用 `void hub.dispose().catch(...)` 即可，不阻塞退出）。

- [ ] **Step 4: Run full gates**

```bash
pnpm --filter @waw/tui typecheck && pnpm --filter @waw/tui test && pnpm --filter @waw/tui build
npx prettier --check "tui/src/**/*.ts" "tui/src/**/*.tsx" "tui/test/**/*.ts"
```

- [ ] **Step 5: Commit**

```bash
git add tui/src/agent/composition.ts tui/src/agent/tools tui/src/config tui/test/composition.test.ts docs/tui.md
git commit -m "feat(tui): composition 装配工具/插件 hub（21 工具 + surface + docs 同步）"
```

---

## 验收（全部任务后人工验证）

```bash
pnpm --filter @waw/tui start
```

1. `/tools` 列出 21 工具；
2. `tool::search` 有空结果（无插件时提示当前无已发现扩展工具）；
3. `plugin::import` 导入含 `mcpServers` 的 `.mcp.json`（先 `plugin::install` 本地目录或直接导入）→ `tool::search` 命中 → `tool::load` → 调用工具成功 → `shell::disable` 后调用被拒 → `shell::enable` 恢复 → `plugin::uninstall` 后 `tool::search` 不再命中；
4. 会话文件 `/resume` 后 `shell::list` 显示禁用延续（同 sessionId）；
5. stub 模式（无 apiKey）下上述 1-3 可跑通（仅 LLM 回包为 stub）。
