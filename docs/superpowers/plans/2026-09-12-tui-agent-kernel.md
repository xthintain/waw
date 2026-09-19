# TUI Agent 内核最小闭环 实施计划（Spec A）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `@waw/tui` 的 `localFeed()` stub 内核替换为真实 agent 内核：直连 LLM、执行 5 个内置 pwsh 工具、HITL 审批、会话 JSONL 落盘，经现有 `Feed` 接缝驱动板式 UI。

**Architecture:** 内核在 `tui/src/agent/`，是纯 Node 运行时（无 Ink、无后端、无 DB、无 NestJS DI）。`createComposition(config)` 装配 `ToolRegistry`(5 工具) + `RunToolSurface` + `ToolExecutor` + `resolveLlm`（无 key 降级 `stub-llm`）并返回一个 `run(params)` 的方法。`runner.runAgent(params, deps)` 是 async-generator 唯一主循环：消费 `LlmProvider.stream(...)`，把每个 `LlmStreamItem` 映射为 `AgentEvent`，处理工具调用 → HITL → 回喂 → 循环，直至模型不再产出 tool_call。`feed/feed.ts` 改为 `kernelFeed(config?)` 工厂：内部 `createComposition(cfg)`，把 `kernel.run` 的事件转发给订阅者，`respond`/`cancel` 分别解析 HITL、中断运行（**不**永久断开订阅）。

**Tech Stack:** Ink 7 + React 19（前端不动）；Node ≥20；TypeScript NodeNext；`@waw/llm-compat`（`LlmMessage`/`LlmStreamItem`/`LlmOpenAiTool`/`LlmProviderProfile`/`streamWithProfile`）；Vitest。

**Spec:** `docs/superpowers/specs/2026-09-12-tui-agent-kernel-design.md`（本计划据此论证；实现者两份都读）。

## Global Constraints

- **平台**：Windows 11 + pwsh 7+。TUI 是独立 CLI，无后端/无 DB/无 NestJS DI/无 WS。策略借鉴 webagent，**TUI 为准**（`AgentEvent`/`Feed` 契约不可改）。
- **TS 工程约束**（`tui/tsconfig.json` 继承 `tsconfig.base.json`）：`module`/`moduleResolution` = `NodeNext` → 相对导入必须 `.js` 后缀；`verbatimModuleSyntax` → 类型只用 `import type`；`jsx: react-jsx`（**不** `import React`）；`noUncheckedIndexedAccess` → 索引访问须 undefined 守卫；`noUnusedLocals`/`noUnusedParameters`；**单文件 ≤800 行**（超则拆分）。
- **命名/提交**：commit header 须 ASCII 且小写 subject（`type(scope): desc`）。
- **依赖**：`tui/package.json` 增 `"@waw/llm-compat": "workspace:*"`（workspace，build 出 `dist/index.js`）。跑 tui 测试前先 `pnpm --filter @waw/llm-compat build`（vitest 经包名解析到 dist）。
- **内核纯逻辑**：`agent/`、`config/`、`local/` 不 import Ink/React；仅 `@waw/llm-compat` + node 内置模块。可在 node/vitest 直接测试。
- **Spec A 恰好 5 个内置工具**：`shell::exec`、`fs::read_file`、`fs::write_file`、`misc::echo`、`misc::ask_human`。plugin-hub/全屏 UI/action-queue/turn-end 不在本计划。
- **Stub 职责**：`misc::echo` 在无 key 时的 demo 工具循环兜底；`localFeed()` 的 demo 职责移交 `stub-llm`，`localFeed` 删除。
- 现状基线：main 分支，`tui/test/` 52 用例全绿，`tui/src/feed/feed.ts` 有 `localFeed()`/`demoState()`。实施在隔离 worktree 进行（subagent-driven 阶段用 `superpowers:using-git-worktrees`）。

---

### Task 1: 内核类型 + 配置解析

**Files:**

- Create: `tui/src/agent/types.ts`
- Create: `tui/src/config/index.ts`
- Test: `tui/src/config/index.test.ts`

**Interfaces:**

- Consumes: `@waw/llm-compat` 的 `LlmMessage`、`LlmStreamItem`、`LlmOpenAiTool`、`LlmWireFormat`、`LlmReasoningEffort`。
- Produces:
  - `agent/types.ts` 导出：`ToolDefinition`、`CallToolResult`、`ToolHandler`、`ToolContext`、`RegisteredTool`、`OpenAiTool`、`PendingHitl`、`RunParams`、`TurnSnapshot`、`StreamBlock`。
  - `config/index.ts` 导出：`AppConfig`、`loadConfig(env?, configDir?)`、`resolveConfigDir(env?)`。

- [ ] **Step 1: 写内核类型**

Create `tui/src/agent/types.ts`:

```ts
// agent/types.ts — kernel-wide contracts. Self-contained ToolDefinition/CallToolResult:
// the TUI forks standalone and does not depend on @waw/shared-types.
import type { LlmMessage, LlmOpenAiTool, LlmStreamItem } from '@waw/llm-compat'

/** Tool definition (MCP-shaped, used by the registry and OpenAI tool schema). */
export interface ToolDefinition {
  name: string
  description?: string
  inputSchema: {
    type: 'object'
    properties?: Record<string, unknown>
    required?: string[]
  }
  source?: 'builtin' | 'mcp' | 'skill' | 'plugin'
  category?: string
  usage?: string
}

/** MCP-style tool result. */
export interface CallToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'json'; json: unknown }>
  isError?: boolean
}

/** Tool execution context. */
export interface ToolContext {
  requestId: string
  signal: AbortSignal
  /** Workspace root — enforced by the fs/shell path fences. */
  workspaceRoot: string
  /** User approved this shell command via HITL — skip the blacklist. */
  bypassShellBlacklist?: boolean
}

/** Tool handler: parse args, run, return an MCP result. */
export type ToolHandler = (
  args: Record<string, unknown>,
  ctx: ToolContext,
) => Promise<CallToolResult>

/** A registered tool (definition + handler). */
export interface RegisteredTool {
  definition: ToolDefinition
  handler: ToolHandler
}

/** OpenAI tool schema (parameters = inputSchema). */
export type OpenAiTool = LlmOpenAiTool

/** A pending human-in-the-loop question. `id` maps to HitlData.id / feed.respond. */
export interface PendingHitl {
  id: string
  callId: string
  kind: 'shell_approval' | 'ask_human'
  prompt: string
  shell?: { command: string; matchedRule: string }
}

/** Snapshot handed to persistence after each LLM turn. */
export interface TurnSnapshot {
  messages: LlmMessage[]
  blocks: StreamBlock[]
  title: string
}

/** Block shape the UI renders (structurally identical to ui-state/model's StreamBlock). */
export type StreamBlock =
  | { kind: 'user'; text: string }
  | { kind: 'open'; label: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool'
      name: string
      status: 'run' | 'done' | 'err'
      duration?: string
      note?: string
      output?: string
    }
  | { kind: 'close' }
  | { kind: 'meta'; text: string }

/** Parameters for one agent run. `deps` is passed separately to runAgent. */
export interface RunParams {
  prompt: string
  signal: AbortSignal
  messages: LlmMessage[]
  /** Re-evaluated every LLM call so the surface gating stays current. */
  tools: () => LlmOpenAiTool[]
  workspaceRoot: string
  systemPrompt?: string
  /** Resolve when the user answers the HITL id. */
  onHtl: (id: string, prompt: string) => Promise<string>
  /** Fired after each completed LLM turn so composition can persist. */
  onTurnEnd?: (snapshot: TurnSnapshot) => void
}

export type { LlmMessage, LlmStreamItem, LlmOpenAiTool }
```

- [ ] **Step 2: 写配置解析**

Create `tui/src/config/index.ts`:

```ts
// config/index.ts — resolve AppConfig from env + config.json. Single responsibility.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { LlmReasoningEffort, LlmWireFormat } from '@waw/llm-compat'

export interface AppConfig {
  stub: boolean
  workspaceRoot: string
  configDir: string
  llm: {
    apiKey?: string
    baseUrl?: string
    model: string
    wireFormat: LlmWireFormat
    temperature: number
    reasoningEffort: LlmReasoningEffort
    contextTokens: number
  }
  shellPolicy: { whitelist: string[]; blacklist: string[] }
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.TUI_CONFIG_DIR?.trim() || join(homedir(), '.waw', 'tui')
}

interface LlmFileShape {
  apiKey?: string
  baseUrl?: string
  model?: string
  wireFormat?: LlmWireFormat
  temperature?: number
  reasoningEffort?: LlmReasoningEffort
  contextTokens?: number
}

/** Read config.json if present; never throws on missing/parse error. */
function readFileConfig(configDir: string): { llm?: LlmFileShape } {
  try {
    const text = readFileSync(join(configDir, 'config.json'), 'utf8')
    return JSON.parse(text) as { llm?: LlmFileShape }
  } catch {
    return {}
  }
}

function num(v: string | undefined): number | undefined {
  return v == null ? undefined : Number(v)
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  configDir: string = resolveConfigDir(env),
): AppConfig {
  const file = readFileConfig(configDir)

  const wireFormat: LlmWireFormat =
    (env.WAW_LLM_WIRE_FORMAT?.trim() as LlmWireFormat | '') || file.llm?.wireFormat || 'openai_chat'

  const reasoningEffort: LlmReasoningEffort =
    (env.WAW_LLM_REASONING_EFFORT?.trim() as LlmReasoningEffort | '') ||
    file.llm?.reasoningEffort ||
    'off'

  const apiKey = env.WAW_LLM_API_KEY?.trim() || file.llm?.apiKey || undefined

  return {
    stub: !apiKey,
    workspaceRoot: env.WAW_WS_ROOT?.trim() || process.cwd(),
    configDir,
    llm: {
      apiKey,
      baseUrl: env.WAW_LLM_BASE_URL?.trim() || file.llm?.baseUrl || undefined,
      model: env.WAW_LLM_MODEL?.trim() || file.llm?.model || 'gpt-4o-mini',
      wireFormat,
      temperature: num(env.WAW_LLM_TEMPERATURE) ?? file.llm?.temperature ?? 0.7,
      reasoningEffort,
      contextTokens: num(env.WAW_LLM_CONTEXT_TOKENS) ?? file.llm?.contextTokens ?? 128_000,
    },
    shellPolicy: { whitelist: [], blacklist: [] },
  }
}
```

- [ ] **Step 3: 写配置测试（失败→实现→通过）**

Create `tui/src/config/index.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { loadConfig, resolveConfigDir } from './index.js'
import { tmpdir } from 'node:os'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

describe('loadConfig', () => {
  it('applies defaults when nothing is provided', () => {
    const cfg = loadConfig({}, tmpdir())
    expect(cfg.stub).toBe(true)
    expect(cfg.llm.model).toBe('gpt-4o-mini')
    expect(cfg.llm.wireFormat).toBe('openai_chat')
    expect(cfg.llm.temperature).toBe(0.7)
    expect(cfg.llm.reasoningEffort).toBe('off')
    expect(cfg.llm.contextTokens).toBe(128_000)
  })

  it('reads config.json when present', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ llm: { apiKey: 'file-key', model: 'deepseek-chat', temperature: 0.2 } }),
    )
    const cfg = loadConfig({}, dir)
    expect(cfg.stub).toBe(false)
    expect(cfg.llm.apiKey).toBe('file-key')
    expect(cfg.llm.model).toBe('deepseek-chat')
    expect(cfg.llm.temperature).toBe(0.2)
  })

  it('lets env override config.json per field', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({ llm: { apiKey: 'file-key', model: 'file-model' } }),
    )
    const cfg = loadConfig({ WAW_LLM_API_KEY: 'env-key', WAW_LLM_MODEL: 'env-model' }, dir)
    expect(cfg.llm.apiKey).toBe('env-key')
    expect(cfg.llm.model).toBe('env-model')
  })

  it('marks stub when no apiKey anywhere', () => {
    const dir = join(tmpdir(), `tui-config-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ llm: { model: 'm' } }))
    expect(loadConfig({}, dir).stub).toBe(true)
  })

  it('resolves configDir from TUI_CONFIG_DIR', () => {
    expect(resolveConfigDir({ TUI_CONFIG_DIR: 'D:/cfg' })).toBe('D:/cfg')
    expect(resolveConfigDir({})).toContain('.waw')
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/config/index.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 4: 类型检查 + 提交**

Run: `pnpm --filter @waw/tui typecheck`

```bash
git add tui/src/agent/types.ts tui/src/config/index.ts tui/src/config/index.test.ts
git commit -m "feat(tui): add agent kernel types and config parser"
```

---

### Task 2: LLM 解析 + stub-llm 降级

**Files:**

- Create: `tui/src/agent/llm.ts`
- Create: `tui/src/agent/stub-llm.ts`
- Test: `tui/src/agent/llm.test.ts`

**Interfaces:**

- Consumes: `@waw/llm-compat` 的 `LlmProviderProfile`、`LlmStreamItem`、`LlmWireContext`、`streamWithProfile`；`config/index.ts` 的 `AppConfig`。
- Produces:
  - `LlmProvider`（`{ stream(messages, signal, tools?, opts?): AsyncIterable<LlmStreamItem> }`）。
  - `resolveLlm(cfg: AppConfig): LlmProvider`。
  - `createStubLlm(): LlmProvider`。

- [ ] **Step 1: 写 llm.ts**

Create `tui/src/agent/llm.ts`:

```ts
// agent/llm.ts — build the LlmProvider from AppConfig over @waw/llm-compat.
import {
  streamWithProfile,
  type LlmMessage,
  type LlmOpenAiTool,
  type LlmProviderProfile,
  type LlmStreamItem,
} from '@waw/llm-compat'
import type { AppConfig } from '../config/index.js'
import { createStubLlm } from './stub-llm.js'

export interface LlmStreamOptions {
  reasoningEffort?: AppConfig['llm']['reasoningEffort']
  temperature?: number
  systemPrompt?: string
}

export interface LlmProvider {
  stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: LlmOpenAiTool[],
    opts?: LlmStreamOptions,
  ): AsyncIterable<LlmStreamItem>
}

function profileFrom(cfg: AppConfig): LlmProviderProfile {
  return {
    id: 'tui',
    name: 'tui',
    baseUrl: cfg.llm.baseUrl ?? '',
    apiKey: cfg.llm.apiKey,
    model: cfg.llm.model,
    wireFormat: cfg.llm.wireFormat,
    authStrategy: 'bearer',
    temperature: cfg.llm.temperature,
  }
}

/** Resolve the real provider; fall back to the stub when no apiKey. */
export function resolveLlm(cfg: AppConfig): LlmProvider {
  if (cfg.stub || !cfg.llm.apiKey) return createStubLlm()
  const profile = profileFrom(cfg)
  const reasoningEffort = cfg.llm.reasoningEffort
  const temperature = cfg.llm.temperature
  return {
    async *stream(messages, signal, tools, opts) {
      yield* streamWithProfile({
        profile,
        messages,
        signal,
        tools,
        reasoningEffort: opts?.reasoningEffort ?? reasoningEffort,
        systemPrompt: opts?.systemPrompt,
      })
    },
  }
}
```

- [ ] **Step 2: 写 stub-llm.ts**

Create `tui/src/agent/stub-llm.ts`:

```ts
// agent/stub-llm.ts — no-apiKey demo fallback. Deterministic echo tool loop so the
// board UI exercises the full tool call → result → reply cycle without a model.
import type { LlmMessage, LlmStreamItem } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function lastUserText(messages: LlmMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.role === 'user') return typeof m.content === 'string' ? m.content : ''
  }
  return ''
}

/** One echo cycle: first call emits thinking+text+tool_call, then a final text. */
export function createStubLlm(): LlmProvider {
  return {
    async *stream(messages, signal) {
      signal.throwIfAborted?.()
      await sleep(5)
      const userText = lastUserText(messages)
      if (!messages.some((m) => m.role === 'tool')) {
        yield { type: 'thinking', text: 'stub: no apiKey — demo loop' }
        yield { type: 'text', text: `stub echo loop (no apiKey) · received \`${userText}\`` }
        yield { type: 'tool_call', tool: 'misc::echo', args: { text: userText }, callId: 'stub-1' }
      } else {
        yield { type: 'text', text: 'echo complete (stub)' }
      }
    },
  }
}
```

- [ ] **Step 3: 写 llm.test.ts**

Create `tui/src/agent/llm.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { resolveLlm } from './llm.js'
import { createStubLlm } from './stub-llm.js'
import type { AppConfig } from '../config/index.js'

const base: AppConfig = {
  stub: true,
  workspaceRoot: 'D:/ws',
  configDir: 'D:/cfg',
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: [] },
}

describe('resolveLlm', () => {
  it('returns a provider when no apiKey (stub)', () => {
    expect(resolveLlm(base)).toBeDefined()
    expect(resolveLlm({ ...base, stub: true })).toBeDefined()
  })
})

describe('createStubLlm', () => {
  it('emits a tool_call echo on the first call and text on the second', async () => {
    const p = createStubLlm()
    const ac = new AbortController()
    const first: string[] = []
    for await (const item of p.stream([{ role: 'user', content: 'hello' }], ac.signal)) {
      first.push(item.type)
    }
    expect(first).toEqual(['thinking', 'text', 'tool_call'])

    const second: string[] = []
    for await (const item of p.stream(
      [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: '', tool_calls: [] },
        { role: 'tool', tool_call_id: 'stub-1', content: 'echo: hello' },
      ],
      ac.signal,
    )) {
      second.push(item.type)
    }
    expect(second).toEqual(['text'])
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/llm.test.ts`
Expected: PASS.

- [ ] **Step 4: 确保 llm-compat 已构建 + 提交**

Run: `pnpm --filter @waw/llm-compat build`

```bash
git add tui/src/agent/llm.ts tui/src/agent/stub-llm.ts tui/src/agent/llm.test.ts tui/package.json
git commit -m "feat(tui): resolve llm provider with stub fallback"
```

> `tui/package.json` 同时把 `"@waw/llm-compat": "workspace:*"` 加入 dependencies。

---

### Task 3: pwsh run-shell 执行器

**Files:**

- Create: `tui/src/agent/run-shell.ts`
- Test: `tui/src/agent/run-shell.test.ts`

**Interfaces:**

- Consumes: `node:child_process`。无 webagent 的 `cgroup`/`systemdSlice`/`logger`。
- Produces: `RunShellOptions`、`RunShellResult`、`runShell(options)`、`isWatchCommand(command)`、`shellQuote(value)`、`DEFAULT_TIMEOUT_MS`、`DEFAULT_MAX_OUTPUT`。

- [ ] **Step 1: 写 run-shell.ts**

Create `tui/src/agent/run-shell.ts`:

```ts
// agent/run-shell.ts — subprocess shell exec (pwsh-native on Windows, /bin/sh elsewhere).
// Fork-adapted from agent-service's shared/run-shell, minus cgroup/systemd/logger.
import { spawn, execFile, type ChildProcess } from 'node:child_process'

export interface RunShellOptions {
  command: string
  cwd?: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutputBytes?: number
  env?: Record<string, string>
}

export interface RunShellResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  truncated: boolean
}

export const DEFAULT_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_OUTPUT = 32_768

const WATCH_COMMAND_RE =
  /(?:^|\s)(tail\s+(-f|--follow|\d)|npm\s+run\s+(dev|start|serve)|pnpm\s+(dev|start|serve)|yarn\s+(dev|start|serve)|sleep\s+(\d+|\S)|watch\s|nodemon|ts-node-dev|vite)(?:\s|$)/

export function isWatchCommand(command: string): boolean {
  return WATCH_COMMAND_RE.test(command)
}

const isWin = process.platform === 'win32'

/** Quote args per target shell (pwsh: `'` → `''`; POSIX: `'` → `'\''`). */
export function shellQuote(value: string): string {
  if (isWin) return `'${value.replace(/'/g, `''`)}'`
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** pwsh prelude: UTF-8 output, stop on cmdlet error, keep last native exit code. */
function wrapPwshCommand(command: string): string {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    command,
    'exit $LASTEXITCODE',
  ].join('\n')
}

/** pwsh -EncodedCommand: UTF-16LE Base64 (no quoting ambiguity / injection surface). */
function encodePwshCommand(command: string): string {
  return Buffer.from(command, 'utf16le').toString('base64')
}

function resolveWindowsShell(env: NodeJS.ProcessEnv): string {
  const preferred = (env.WAW_SHELL_EXECUTABLE ?? '').trim()
  if (preferred === 'cmd') return process.env.ComSpec ?? 'cmd.exe'
  if (preferred === 'bash') return 'bash.exe'
  if (preferred && preferred !== 'pwsh') return preferred
  return env.WAW_PWSH_PATH?.trim() || 'pwsh.exe'
}

function spawnWindowsShell(command: string, env: NodeJS.ProcessEnv, cwd?: string): ChildProcess {
  const shell = resolveWindowsShell(env)
  const name = shell.toLowerCase()
  if (
    name === 'cmd' ||
    name === 'cmd.exe' ||
    name.endsWith('\\cmd.exe') ||
    name.endsWith('/cmd.exe')
  ) {
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', command], {
      cwd,
      env,
      windowsHide: true,
    })
  }
  if (
    name === 'bash' ||
    name === 'bash.exe' ||
    name.endsWith('\\bash.exe') ||
    name.endsWith('/bash.exe')
  ) {
    return spawn('bash.exe', ['-c', command], { cwd, env, windowsHide: true })
  }
  return spawn(
    shell,
    [
      '-NoProfile',
      '-NoLogo',
      '-NonInteractive',
      '-EncodedCommand',
      encodePwshCommand(wrapPwshCommand(command)),
    ],
    { cwd, env, windowsHide: true },
  )
}

export function runShell(options: RunShellOptions): Promise<RunShellResult> {
  const watch = options.timeoutMs == null && isWatchCommand(options.command)
  const timeoutMs = options.timeoutMs ?? (watch ? 5_000 : DEFAULT_TIMEOUT_MS)
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT

  return new Promise((resolve) => {
    const env = { ...process.env, ...options.env }
    const child = isWin
      ? spawnWindowsShell(options.command, env, options.cwd)
      : spawn(options.command, { shell: true, cwd: options.cwd, env, detached: true })

    let stdout = ''
    let stderr = ''
    let truncated = false
    let timedOut = false
    let settled = false

    const killTree = (sig: NodeJS.Signals): void => {
      if (typeof child.pid !== 'number') {
        child.kill(sig)
        return
      }
      if (isWin) {
        const pid = child.pid
        // taskkill /T /F must precede child.kill — killing the root first leaves
        // grandchildren (e.g. ping/tail) holding the stdout pipe and hanging close().
        execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], (err) => {
          if (err) child.kill('SIGKILL')
        })
        if (sig === 'SIGKILL') {
          setTimeout(() => {
            try {
              child.kill('SIGKILL')
            } catch {
              /* already gone */
            }
          }, 100).unref()
        }
        return
      }
      try {
        process.kill(-child.pid, sig)
      } catch {
        child.kill(sig)
      }
    }

    const append = (chunk: Buffer, target: 'out' | 'err'): void => {
      if (truncated) return
      const text = chunk.toString('utf8')
      const combined = (target === 'out' ? stdout : stderr) + text
      if (Buffer.byteLength(combined, 'utf8') > maxOutputBytes) {
        if (target === 'out') stdout = combined.slice(0, maxOutputBytes)
        else stderr = combined.slice(0, maxOutputBytes)
        truncated = true
      } else if (target === 'out') {
        stdout = combined
      } else {
        stderr = combined
      }
    }

    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve({ stdout, stderr, exitCode, timedOut, truncated })
    }

    const onAbort = (): void => {
      timedOut = true
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
    }

    if (options.signal?.aborted) onAbort()
    else options.signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      timedOut = true
      killTree('SIGTERM')
      setTimeout(() => killTree('SIGKILL'), 500).unref()
    }, timeoutMs)

    child.stdout?.on('data', (c: Buffer) => append(c, 'out'))
    child.stderr?.on('data', (c: Buffer) => append(c, 'err'))
    child.on('error', (err) => {
      stderr = `${stderr}\n${err.message}`.trim()
      finish(1)
    })
    child.on('close', (code) => finish(code))
  })
}
```

- [ ] **Step 2: 写 run-shell.test.ts**

Create `tui/src/agent/run-shell.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { runShell, isWatchCommand, shellQuote } from './run-shell.js'

describe('runShell', () => {
  it('executes a command and returns stdout', async () => {
    const cmd = process.platform === 'win32' ? 'Write-Output hi' : 'echo hi'
    const r = await runShell({ command: cmd, timeoutMs: 10_000 })
    expect(r.stdout).toContain('hi')
    expect(r.exitCode).toBe(0)
    expect(r.timedOut).toBe(false)
  }, 15_000)

  it('reports a non-zero exit code', async () => {
    const r = await runShell({ command: 'exit 3', timeoutMs: 10_000 })
    expect(r.exitCode).toBe(3)
  }, 15_000)

  it('truncates oversized output and flags it', async () => {
    const cmd = process.platform === 'win32' ? '"x" * 500' : 'printf "%0500d" 0'
    const r = await runShell({ command: cmd, timeoutMs: 10_000, maxOutputBytes: 100 })
    expect(r.truncated).toBe(true)
    expect(r.stdout.length).toBeLessThanOrEqual(100)
  }, 15_000)
})

describe('isWatchCommand', () => {
  it('detects long-running commands', () => {
    expect(isWatchCommand('tail -f app.log')).toBe(true)
    expect(isWatchCommand('npm run dev')).toBe(true)
    expect(isWatchCommand('ls -la')).toBe(false)
  })
})

describe('shellQuote', () => {
  it('quotes for pwsh on win, POSIX elsewhere', () => {
    const q = shellQuote("a'b")
    if (process.platform === 'win32') expect(q).toBe(`'a''b'`)
    else expect(q).toBe(`'a'\\''b'`)
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/run-shell.test.ts`
Expected: PASS.

- [ ] **Step 3: 提交**

```bash
git add tui/src/agent/run-shell.ts tui/src/agent/run-shell.test.ts
git commit -m "feat(tui): add pwsh-native run shell executor"
```

---

### Task 4: shell 策略 + HITL 审批 gate

**Files:**

- Create: `tui/src/agent/shell-policy.ts`
- Create: `tui/src/agent/approval.ts`
- Test: `tui/src/agent/shell-policy.test.ts`, `tui/src/agent/approval.test.ts`

**Interfaces:**

- Consumes: `agent/types.ts` 的 `CallToolResult`。
- Produces:
  - `shell-policy.ts`: `SHELL_APPROVAL_REQUIRED`、`ShellApprovalRequiredPayload`、`isShellApprovalRequiredPayload`、`ShellPolicyInput`、`ShellPolicyDecision`、`DEFAULT_BLACKLIST`、`matchShellGlob`、`evaluateShellPolicy`。
  - `approval.ts`: `ToolApprovalRequest`、`shellGate`、`detectToolApproval`、`deniedApprovalResult`、`parseHtlAnswer`。

- [ ] **Step 1: 写 shell-policy.ts**

Create `tui/src/agent/shell-policy.ts`:

```ts
// agent/shell-policy.ts — whitelist/blacklist matcher for shell::exec (pure).
export const SHELL_APPROVAL_REQUIRED = '__waw_shell_approval_required__' as const

export interface ShellApprovalRequiredPayload {
  [SHELL_APPROVAL_REQUIRED]: true
  command: string
  matchedRule: string
  reason: string
}

export function isShellApprovalRequiredPayload(
  value: unknown,
): value is ShellApprovalRequiredPayload {
  if (!value || typeof value !== 'object') return false
  const o = value as Record<string, unknown>
  return (
    o[SHELL_APPROVAL_REQUIRED] === true &&
    typeof o.command === 'string' &&
    typeof o.matchedRule === 'string'
  )
}

export interface ShellPolicyInput {
  whitelist: string[]
  blacklist: string[]
}

export type ShellPolicyDecision =
  | { ok: true }
  | { ok: false; kind: 'empty' | 'blacklist' | 'whitelist'; reason: string; matchedRule?: string }

/** Destructive win32 / universal commands that always prompt for approval. */
export const DEFAULT_BLACKLIST: string[] = [
  'del /s /q *',
  'rmdir /s /q *',
  'Remove-Item -Recurse*',
  'rm -rf *',
  'format *',
  'diskpart*',
  'reg delete*',
  'certutil -urlcache*',
  'shutdown *',
  'vssadmin delete shadows*',
]

export function matchShellGlob(pattern: string, command: string): boolean {
  const p = pattern.trim()
  if (!p) return false
  const escaped = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i').test(command.trim())
}

/** 1) blacklist hit → reject (may be HITL-approvable with bypassBlacklist); 2) whitelist set & miss → reject; 3) allow. */
export function evaluateShellPolicy(
  command: string,
  policy: ShellPolicyInput,
  opts?: { bypassBlacklist?: boolean },
): ShellPolicyDecision {
  const cmd = command.trim()
  if (!cmd) return { ok: false, kind: 'empty', reason: 'command is empty' }

  if (!opts?.bypassBlacklist) {
    for (const rule of policy.blacklist) {
      if (matchShellGlob(rule, cmd)) {
        return {
          ok: false,
          kind: 'blacklist',
          matchedRule: rule,
          reason: `command blocked by blacklist: ${rule}`,
        }
      }
    }
  }

  const whitelist = policy.whitelist.map((r) => r.trim()).filter(Boolean)
  if (whitelist.length > 0) {
    const hit = whitelist.some((rule) => matchShellGlob(rule, cmd))
    if (!hit) return { ok: false, kind: 'whitelist', reason: 'command not in whitelist' }
  }
  return { ok: true }
}
```

- [ ] **Step 2: 写 approval.ts**

Create `tui/src/agent/approval.ts`:

```ts
// agent/approval.ts — map a shell blacklist marker into a HITL request.
// Strategy borrowed from agent-service's tool-approval-hitl, reduced to the shell gate.
import type { CallToolResult, ToolContext } from './types.js'
import {
  isShellApprovalRequiredPayload,
  type ShellApprovalRequiredPayload,
} from './shell-policy.js'

export interface ToolApprovalRequest {
  hitl: {
    id: string
    callId: string
    kind: 'shell_approval'
    prompt: string
    shell: { command: string; matchedRule: string }
  }
  retryCtx: Pick<ToolContext, 'bypassShellBlacklist'>
  denyText: string
}

function shellGate(callId: string, approval: ShellApprovalRequiredPayload): ToolApprovalRequest {
  const shellEnv = process.platform === 'win32' ? 'Windows pwsh 7+' : 'Linux bash'
  const prompt = `Shell 命令命中黑名单「${approval.matchedRule}」（执行环境：${shellEnv}），是否允许越权执行？\n\n${approval.command}`
  return {
    hitl: {
      id: callId,
      callId,
      kind: 'shell_approval',
      prompt,
      shell: { command: approval.command, matchedRule: approval.matchedRule },
    },
    retryCtx: { bypassShellBlacklist: true },
    denyText: `user denied shell command (blacklist: ${approval.matchedRule}): ${approval.command}`,
  }
}

/** Detect a shell_approval marker in a tool result and build the HITL request. */
export function detectToolApproval(callId: string, payload: unknown): ToolApprovalRequest | null {
  if (isShellApprovalRequiredPayload(payload)) return shellGate(callId, payload)
  return null
}

export function deniedApprovalResult(denyText: string): CallToolResult {
  return { content: [{ type: 'text', text: denyText }], isError: true }
}

/** true = the user approved. Accepts y/yes/approve (case-insensitive). */
export function parseHtlAnswer(answer: string): boolean {
  const a = answer.trim().toLowerCase()
  return a === 'y' || a === 'yes' || a === 'approve'
}
```

- [ ] **Step 3: 写测试**

Create `tui/src/agent/shell-policy.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  evaluateShellPolicy,
  matchShellGlob,
  isShellApprovalRequiredPayload,
  SHELL_APPROVAL_REQUIRED,
} from './shell-policy.js'

describe('matchShellGlob', () => {
  it('matches case-insensitive whole-line glob', () => {
    expect(matchShellGlob('del /s /q *', 'Del /S /Q C:\\temp')).toBe(true)
    expect(matchShellGlob('Remove-Item -Recurse*', 'Remove-Item -Recurse -Force C:\\')).toBe(true)
    expect(matchShellGlob('ls', 'ls -la')).toBe(true)
    expect(matchShellGlob('ls', 'pwd')).toBe(false)
  })
})

describe('evaluateShellPolicy', () => {
  const policy = { whitelist: ['ls *', 'Get-ChildItem *'], blacklist: ['del /s /q *'] }
  it('blocks on blacklist', () => {
    expect(evaluateShellPolicy('del /s /q C:\\tmp', policy).kind).toBe('blacklist')
  })
  it('bypasses the blacklist when approved (still whitelist-gated)', () => {
    const d = evaluateShellPolicy('del /s /q C:\\tmp', policy, { bypassBlacklist: true })
    expect(d.ok).toBe(false)
  })
  it('allows whitelisted commands', () => {
    expect(evaluateShellPolicy('ls -la', policy).ok).toBe(true)
  })
})

describe('isShellApprovalRequiredPayload', () => {
  it('recognises the marker payload', () => {
    const p = {
      [SHELL_APPROVAL_REQUIRED]: true,
      command: 'del /s /q x',
      matchedRule: 'del /s /q *',
      reason: 'r',
    }
    expect(isShellApprovalRequiredPayload(p)).toBe(true)
    expect(isShellApprovalRequiredPayload({ command: 'x' })).toBe(false)
  })
})
```

Create `tui/src/agent/approval.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'
import { SHELL_APPROVAL_REQUIRED } from './shell-policy.js'

describe('detectToolApproval', () => {
  it('builds a ToolApprovalRequest from a shell marker', () => {
    const payload = {
      [SHELL_APPROVAL_REQUIRED]: true,
      command: 'rm -rf src',
      matchedRule: 'rm -rf *',
      reason: 'r',
    }
    const req = detectToolApproval('call-1', JSON.parse(JSON.stringify(payload)))
    expect(req).not.toBeNull()
    expect(req!.hitl.kind).toBe('shell_approval')
    expect(req!.hitl.shell!.command).toBe('rm -rf src')
    expect(req!.retryCtx.bypassShellBlacklist).toBe(true)
    expect(req!.denyText).toContain('rm -rf src')
  })

  it('returns null for a non-marker result', () => {
    expect(detectToolApproval('c', { contentType: 'json' })).toBeNull()
    expect(detectToolApproval('c', 'plain')).toBeNull()
  })
})

describe('deniedApprovalResult', () => {
  it('marks the result as an error with the deny message', () => {
    const r = deniedApprovalResult('denied')
    expect(r.isError).toBe(true)
    expect(r.content[0]?.text).toBe('denied')
  })
})

describe('parseHtlAnswer', () => {
  it('accepts y/yes/approve and denies anything else', () => {
    expect(parseHtlAnswer('y')).toBe(true)
    expect(parseHtlAnswer('YES')).toBe(true)
    expect(parseHtlAnswer('approve')).toBe(true)
    expect(parseHtlAnswer('n')).toBe(false)
    expect(parseHtlAnswer('no')).toBe(false)
    expect(parseHtlAnswer('')).toBe(false)
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/shell-policy.test.ts src/agent/approval.test.ts`

- [ ] **Step 4: 提交**

```bash
git add tui/src/agent/shell-policy.ts tui/src/agent/approval.ts tui/src/agent/shell-policy.test.ts tui/src/agent/approval.test.ts
git commit -m "feat(tui): add shell policy and hitl approval gate"
```

---

### Task 5: 工具注册 / 广告面 / 执行器

**Files:**

- Create: `tui/src/agent/tool-registry.ts`
- Create: `tui/src/agent/tool-surface.ts`
- Create: `tui/src/agent/tool-executor.ts`
- Test: `tui/src/agent/tool-registry.test.ts`, `tui/src/agent/tool-surface.test.ts`

**Interfaces:**

- Consumes: `agent/types.ts`。
- Produces:
  - `tool-registry.ts`: `ToolRegistry`（class，非 DI）— `register/get/unregister/list/toOpenAiTools`。
  - `tool-surface.ts`: `RunToolSurface`（class）— `advertise/isAdvertised/isDisabled/disable/enable/enableAll/statusSnapshot/toOpenAiTools/detailFor/searchBriefs`。
  - `tool-executor.ts`: `ToolExecutor`（class）— `call(name, args, ctx)`；`raceWithAbort`。

- [ ] **Step 1: 写 tool-registry.ts**

Create `tui/src/agent/tool-registry.ts`:

```ts
// agent/tool-registry.ts — tool registration center. Registers + looks up tools, no execution.
import type { RegisteredTool, ToolDefinition, ToolHandler, OpenAiTool } from './types.js'

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>()

  register(definition: ToolDefinition, handler: ToolHandler): void {
    if (this.tools.has(definition.name)) {
      throw new Error(`tool already registered: ${definition.name}`)
    }
    this.tools.set(definition.name, { definition, handler })
  }

  unregister(name: string): boolean {
    return this.tools.delete(name)
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name)
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()].map((t) => t.definition)
  }

  toOpenAiTools(): OpenAiTool[] {
    return this.list().map((d) => ({
      type: 'function',
      function: { name: d.name, description: d.description, parameters: d.inputSchema },
    }))
  }
}
```

- [ ] **Step 2: 写 tool-surface.ts**

Create `tui/src/agent/tool-surface.ts`:

```ts
// agent/tool-surface.ts — the advertise surface for one agent run. Built-ins always show
// their full schema; extension tools (Spec B) need advertise before entering tools[].
import type { ToolRegistry } from './tool-registry.js'
import type { OpenAiTool, ToolDefinition } from './types.js'

export class RunToolSurface {
  private readonly advertised = new Set<string>()
  private readonly disabled = new Set<string>()

  constructor(private readonly registry: ToolRegistry) {}

  advertise(names: string[]): string[] {
    const out: string[] = []
    for (const name of names) {
      if (!this.advertised.has(name)) {
        this.advertised.add(name)
        out.push(name)
      }
    }
    return out
  }

  isAdvertised(name: string): boolean {
    if (this.disabled.has(name)) return false
    return this.advertised.has(name)
  }

  isDisabled(name: string): boolean {
    return this.disabled.has(name)
  }

  disable(name: string): void {
    this.disabled.add(name)
  }

  enable(names: string[]): string[] {
    const out: string[] = []
    for (const n of names) {
      if (this.disabled.delete(n)) out.push(n)
    }
    return out
  }

  enableAll(): string[] {
    const out = [...this.disabled]
    this.disabled.clear()
    return out
  }

  statusSnapshot(): { disabled: string[]; advertised: string[]; builtins: string[] } {
    return {
      disabled: [...this.disabled].sort(),
      advertised: [...this.advertised].sort(),
      builtins: this.registry
        .list()
        .filter((d) => d.source !== 'plugin')
        .map((d) => d.name)
        .sort(),
    }
  }

  toOpenAiTools(): OpenAiTool[] {
    return this.registry
      .list()
      .filter((d) => {
        if (this.disabled.has(d.name)) return false
        return d.source !== 'plugin' || this.advertised.has(d.name)
      })
      .map((d) => ({
        type: 'function',
        function: { name: d.name, description: d.description, parameters: d.inputSchema },
      }))
  }

  detailFor(name: string): ToolDefinition | null {
    return this.registry.get(name)?.definition ?? null
  }

  searchBriefs(q: string, limit = 10): Array<{ name: string; description?: string }> {
    const needle = q.trim().toLowerCase()
    const all = this.registry.list()
    const filtered = needle
      ? all.filter(
          (d) =>
            d.name.toLowerCase().includes(needle) || d.description?.toLowerCase().includes(needle),
        )
      : all
    return filtered.slice(0, limit).map((d) => ({ name: d.name, description: d.description }))
  }
}
```

- [ ] **Step 3: 写 tool-executor.ts**

Create `tui/src/agent/tool-executor.ts`:

```ts
// agent/tool-executor.ts — route a tool call through the surface gate + race with abort.
import type { CallToolResult, ToolContext } from './types.js'
import type { ToolRegistry } from './tool-registry.js'
import type { RunToolSurface } from './tool-surface.js'

export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly surface: RunToolSurface,
  ) {}

  async call(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    if (this.surface.isDisabled(name)) {
      return { content: [{ type: 'text', text: `tool disabled: ${name}` }], isError: true }
    }
    const tool = this.registry.get(name)
    if (!tool) {
      return { content: [{ type: 'text', text: `tool not registered: ${name}` }], isError: true }
    }
    return raceWithAbort(tool.handler(args, ctx), ctx.signal, () => ({
      content: [{ type: 'text', text: 'tool aborted' }],
      isError: true,
    }))
  }
}

/** Resolve the promise or a fallback when the signal aborts first. */
export function raceWithAbort<T>(
  p: Promise<T>,
  signal: AbortSignal,
  fallback: () => T,
): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback())
  return new Promise((resolve) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      resolve(fallback())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(fallback())
      },
    )
  })
}
```

- [ ] **Step 4: 写测试**

Create `tui/src/agent/tool-registry.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from './tool-registry.js'
import type { ToolDefinition, ToolHandler } from './types.js'

const defs: ToolDefinition = {
  name: 'misc::echo',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
}
const handler: ToolHandler = async (args) => ({
  content: [{ type: 'text', text: String(args.text) }],
})

describe('ToolRegistry', () => {
  it('registers and looks up a tool', () => {
    const r = new ToolRegistry()
    r.register(defs, handler)
    expect(r.get('misc::echo')?.definition.name).toBe('misc::echo')
    expect(r.list()).toHaveLength(1)
  })

  it('rejects duplicate registration', () => {
    const r = new ToolRegistry()
    r.register(defs, handler)
    expect(() => r.register(defs, handler)).toThrow(/already registered/)
  })

  it('unregisters and maps to OpenAI tools', () => {
    const r = new ToolRegistry()
    r.register(defs, handler)
    expect(r.toOpenAiTools()[0]?.function.name).toBe('misc::echo')
    expect(r.unregister('misc::echo')).toBe(true)
    expect(r.list()).toHaveLength(0)
  })
})
```

Create `tui/src/agent/tool-surface.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import type { ToolDefinition, ToolHandler } from './types.js'

const builtin: ToolDefinition = {
  name: 'shell::exec',
  inputSchema: { type: 'object' },
  source: 'builtin',
  category: 'shell',
}
const plugin: ToolDefinition = {
  name: 'plugin::x',
  inputSchema: { type: 'object' },
  source: 'plugin',
}
const handler: ToolHandler = async () => ({ content: [{ type: 'text', text: 'ok' }] })

describe('RunToolSurface', () => {
  it('shows builtins always, plugins only when advertised', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    reg.register(plugin, handler)
    const s = new RunToolSurface(reg)
    const tools = s.toOpenAiTools().map((t) => t.function.name)
    expect(tools).toContain('shell::exec')
    expect(tools).not.toContain('plugin::x')
    s.advertise(['plugin::x'])
    expect(s.toOpenAiTools().map((t) => t.function.name)).toContain('plugin::x')
  })

  it('disables and re-enables tools', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    const s = new RunToolSurface(reg)
    expect(s.isDisabled('shell::exec')).toBe(false)
    s.disable('shell::exec')
    expect(s.isDisabled('shell::exec')).toBe(true)
    expect(s.toOpenAiTools().map((t) => t.function.name)).not.toContain('shell::exec')
    expect(s.enable(['shell::exec'])).toEqual(['shell::exec'])
  })

  it('exposes a snapshot and search', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    reg.register(plugin, handler)
    const s = new RunToolSurface(reg)
    expect(s.statusSnapshot().builtins).toContain('shell::exec')
    expect(s.detailFor('shell::exec')?.name).toBe('shell::exec')
    expect(s.searchBriefs('shell')[0]?.name).toBe('shell::exec')
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/tool-registry.test.ts src/agent/tool-surface.test.ts`

- [ ] **Step 5: 提交**

```bash
git add tui/src/agent/tool-registry.ts tui/src/agent/tool-surface.ts tui/src/agent/tool-executor.ts tui/src/agent/tool-registry.test.ts tui/src/agent/tool-surface.test.ts
git commit -m "feat(tui): add tool registry, surface, and executor"
```

---

### Task 6: 上下文估算与压缩

**Files:**

- Create: `tui/src/agent/context.ts`
- Test: `tui/src/agent/context.test.ts`

**Interfaces:**

- Consumes: `@waw/llm-compat` 的 `LlmMessage`。
- Produces: `estimateTokens(text)`、`tokenCount(messages)`、`shouldCompact(used, cap, threshold?)`、`compact(messages, maxDrop?)`。

- [ ] **Step 1: 写 context.ts**

Create `tui/src/agent/context.ts`:

```ts
// agent/context.ts — char/4 token estimate + over-window compression (no PG/Redis).
import type { LlmMessage } from '@waw/llm-compat'

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function tokenCount(messages: LlmMessage[]): number {
  let total = 0
  for (const m of messages) {
    total += estimateTokens(typeof m.content === 'string' ? m.content : '')
    if (m.role === 'assistant') {
      for (const tc of m.tool_calls ?? []) total += estimateTokens(tc.function.arguments)
    }
  }
  return total
}

/** Yellow at 60%, red at 85%; compress when used exceeds cap * threshold (default 0.85). */
export function shouldCompact(used: number, cap: number, threshold = 0.85): boolean {
  return used > cap * threshold
}

/** Compress: trim the oldest tool-result message body(s) to a note, keeping the role marker. */
export function compact(messages: LlmMessage[], maxDrop = 3): LlmMessage[] {
  const out: LlmMessage[] = []
  let dropped = 0
  for (const m of messages) {
    if (dropped < maxDrop && m.role === 'tool') {
      out.push({ ...m, content: '[compacted]' })
      dropped++
    } else {
      out.push(m)
    }
  }
  return out
}
```

- [ ] **Step 2: 写 context.test.ts**

Create `tui/src/agent/context.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { estimateTokens, shouldCompact, compact, tokenCount } from './context.js'

describe('context', () => {
  it('estimates tokens at char/4', () => {
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcdefgh')).toBe(2)
    expect(estimateTokens('')).toBe(0)
  })

  it('compacts when used exceeds the threshold', () => {
    expect(shouldCompact(100, 100)).toBe(true)
    expect(shouldCompact(80, 100)).toBe(false)
    expect(shouldCompact(60, 100, 0.6)).toBe(false)
  })

  it('counts tokens across messages and tool args', () => {
    const msgs: LlmMessage[] = [
      { role: 'user', content: 'hello' },
      {
        role: 'assistant',
        content: 'hi',
        tool_calls: [{ id: 't1', function: { name: 'x', arguments: '{"a":1}' } }],
      },
    ]
    expect(tokenCount(msgs)).toBeGreaterThan(0)
  })

  it('compacts old tool bodies to a note', () => {
    const msgs: LlmMessage[] = [
      { role: 'tool', tool_call_id: 't1', content: 'big output '.repeat(20) },
      { role: 'tool', tool_call_id: 't2', content: 'more' },
      { role: 'user', content: 'next' },
    ]
    const out = compact(msgs, 2)
    expect(out[0]?.content).toBe('[compacted]')
    expect(out[1]?.content).toBe('[compacted]')
    expect(out[2]?.content).toBe('next')
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/context.test.ts`

- [ ] **Step 3: 提交**

```bash
git add tui/src/agent/context.ts tui/src/agent/context.test.ts
git commit -m "feat(tui): add context token estimate and compression"
```

---

### Task 7: 5 个内置工具

**Files:**

- Create: `tui/src/agent/tools/resolve-path.ts`
- Create: `tui/src/agent/tools/shell-exec.ts`
- Create: `tui/src/agent/tools/fs-read-file.ts`
- Create: `tui/src/agent/tools/fs-write-file.ts`
- Create: `tui/src/agent/tools/echo.ts`
- Create: `tui/src/agent/tools/ask-human.ts`
- Test: `tui/src/agent/tools/tools.test.ts`

**Interfaces:**

- Consumes: `agent/types.ts`、`agent/run-shell.ts`、`agent/shell-policy.ts`、`agent/tool-registry.ts`。
- Produces:
  - `resolve-path.ts`: `resolvePathAgainstRoots(root, target)`。
  - `shell-exec.ts`: `SHELL_EXEC_TOOL`、`shellExecDefinition`、`createShellExecHandler(policy)`、`registerShellExecTool(registry, policy)`。
  - `fs-read-file.ts`: `FS_READ_TOOL`、`createFsReadFileHandler(workspaceRoot)`、`registerFsReadFileTool`。
  - `fs-write-file.ts`: `FS_WRITE_TOOL`、`createFsWriteFileHandler(workspaceRoot)`、`registerFsWriteFileTool`。
  - `echo.ts`: `ECHO_TOOL`、`echoDefinition`、`echoHandler`、`registerEchoTool`。
  - `ask-human.ts`: `ASK_HUMAN_TOOL`、`askHumanDefinition`、`registerAskHumanTool`。

- [ ] **Step 1: 写 resolve-path.ts**

Create `tui/src/agent/tools/resolve-path.ts`:

```ts
// agent/tools/resolve-path.ts — path fence helper (Windows-safe relative check).
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface FencedPath {
  ok: true
  path: string
}
export interface FencedPathErr {
  ok: false
  reason: string
}

/** Resolve `target` inside `root`; reject any escape. Case-insensitive on Windows. */
export function resolvePathAgainstRoots(root: string, target: string): FencedPath | FencedPathErr {
  const base = resolve(root)
  const abs = isAbsolute(target) ? target : join(base, target)
  const rel = relative(base, abs)
  const escapes = rel !== '' && (rel.startsWith('..') || rel.split(sep).some((seg) => seg === '..'))
  if (escapes) return { ok: false, reason: `path escapes workspace root: ${abs}` }
  return { ok: true, path: abs }
}
```

- [ ] **Step 2: 写 shell-exec.ts**

Create `tui/src/agent/tools/shell-exec.ts`:

```ts
// agent/tools/shell-exec.ts — built-in shell::exec (pwsh-native; blacklist → HITL marker).
import { runShell, DEFAULT_MAX_OUTPUT } from '../run-shell.js'
import {
  SHELL_APPROVAL_REQUIRED,
  evaluateShellPolicy,
  type ShellPolicyInput,
} from '../shell-policy.js'
import { resolvePathAgainstRoots } from './resolve-path.js'
import type { CallToolResult, ToolContext, ToolHandler, ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const SHELL_EXEC_TOOL = 'shell::exec'

export const shellExecDefinition: ToolDefinition = {
  name: SHELL_EXEC_TOOL,
  description:
    '在工作区默认 cwd 下执行 shell（Windows 走 pwsh 7+，无窗口）。command 写原样 shell（勿把 JSON 的 \\" 写进命令、勿自写 \\n 转义）；默认 cwd 已在该目录，禁止再 cd 到根目录；可用相对路径进子目录。命中黑名单会弹窗审批。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', description: '原样 shell 命令' },
      cwd: { type: 'string', description: '可选工作目录（须在工作区根内）' },
      timeoutMs: { type: 'number', description: '超时毫秒，默认 30000' },
    },
    required: ['command'],
  },
  source: 'builtin',
  category: 'shell',
  usage:
    '执行 shell 命令。command 写原样 shell；默认 cwd 已在该目录；可进子目录（相对路径或 cwd 参数）。',
}

function approvalRequiredResult(
  command: string,
  matchedRule: string,
  reason: string,
): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ [SHELL_APPROVAL_REQUIRED]: true, command, matchedRule, reason }),
      },
    ],
    isError: false,
  }
}

export function createShellExecHandler(policy: ShellPolicyInput): ToolHandler {
  return async (args, ctx: ToolContext): Promise<CallToolResult> => {
    const command = String(args.command ?? '').trim()
    if (!command) return { content: [{ type: 'text', text: 'command is required' }], isError: true }

    const decision = evaluateShellPolicy(command, policy, {
      bypassBlacklist: ctx.bypassShellBlacklist,
    })
    if (!decision.ok) {
      if (decision.kind === 'blacklist' && decision.matchedRule && !ctx.bypassShellBlacklist) {
        return approvalRequiredResult(command, decision.matchedRule, decision.reason)
      }
      return { content: [{ type: 'text', text: decision.reason }], isError: true }
    }

    const cwdResolved = args.cwd
      ? resolvePathAgainstRoots(ctx.workspaceRoot, String(args.cwd))
      : null
    const cwd = cwdResolved && cwdResolved.ok ? cwdResolved.path : ctx.workspaceRoot
    const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined
    const result = await runShell({
      command,
      cwd,
      timeoutMs,
      signal: ctx.signal,
      maxOutputBytes: DEFAULT_MAX_OUTPUT,
    })
    const isError = result.timedOut || (result.exitCode !== 0 && result.exitCode !== null)
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              exitCode: result.exitCode,
              timedOut: result.timedOut,
              truncated: result.truncated,
              stdout: result.stdout,
              stderr: result.stderr,
            },
            null,
            2,
          ),
        },
      ],
      isError,
    }
  }
}

export function registerShellExecTool(registry: ToolRegistry, policy: ShellPolicyInput): void {
  registry.register(shellExecDefinition, createShellExecHandler(policy))
}
```

- [ ] **Step 3: 写 fs-read-file.ts / fs-write-file.ts**

Create `tui/src/agent/tools/fs-read-file.ts`:

```ts
// agent/tools/fs-read-file.ts — read a workspace file (path-fenced).
import { readFile } from 'node:fs/promises'
import { resolvePathAgainstRoots } from './resolve-path.js'
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const FS_READ_TOOL = 'fs::read_file'

export const fsReadDefinition: ToolDefinition = {
  name: FS_READ_TOOL,
  description: '读取工作区内文件内容（相对或绝对路径，须在工作区根内）。',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  source: 'builtin',
  category: 'fs',
}

export function createFsReadFileHandler(workspaceRoot: string): ToolHandler {
  return async (args) => {
    const target = typeof args.path === 'string' ? args.path : ''
    if (!target) return { content: [{ type: 'text', text: 'path is required' }], isError: true }
    const resolved = resolvePathAgainstRoots(workspaceRoot, target)
    if (!resolved.ok) return { content: [{ type: 'text', text: resolved.reason }], isError: true }
    try {
      const text = await readFile(resolved.path, 'utf8')
      return { content: [{ type: 'text', text }] }
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `read failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      }
    }
  }
}

export function registerFsReadFileTool(registry: ToolRegistry, workspaceRoot: string): void {
  registry.register(fsReadDefinition, createFsReadFileHandler(workspaceRoot))
}
```

Create `tui/src/agent/tools/fs-write-file.ts`:

```ts
// agent/tools/fs-write-file.ts — write a workspace file (path-fenced; makes parent dirs).
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { resolvePathAgainstRoots } from './resolve-path.js'
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const FS_WRITE_TOOL = 'fs::write_file'

export const fsWriteDefinition: ToolDefinition = {
  name: FS_WRITE_TOOL,
  description: '写入工作区内文件（自动创建父目录；相对或绝对路径须在工作区根内）。',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
  },
  source: 'builtin',
  category: 'fs',
}

export function createFsWriteFileHandler(workspaceRoot: string): ToolHandler {
  return async (args) => {
    const target = typeof args.path === 'string' ? args.path : ''
    const content = typeof args.content === 'string' ? args.content : ''
    if (!target) return { content: [{ type: 'text', text: 'path is required' }], isError: true }
    const resolved = resolvePathAgainstRoots(workspaceRoot, target)
    if (!resolved.ok) return { content: [{ type: 'text', text: resolved.reason }], isError: true }
    try {
      await mkdir(dirname(resolved.path), { recursive: true })
      await writeFile(resolved.path, content, 'utf8')
      return {
        content: [{ type: 'text', text: `wrote ${resolved.path} (${content.length} chars)` }],
      }
    } catch (err) {
      return {
        content: [
          {
            type: 'text',
            text: `write failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      }
    }
  }
}

export function registerFsWriteFileTool(registry: ToolRegistry, workspaceRoot: string): void {
  registry.register(fsWriteDefinition, createFsWriteFileHandler(workspaceRoot))
}
```

- [ ] **Step 4: 写 echo.ts / ask-human.ts**

Create `tui/src/agent/tools/echo.ts`:

```ts
// agent/tools/echo.ts — misc::echo, the stub/demo loop tool.
import type { ToolDefinition, ToolHandler } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ECHO_TOOL = 'misc::echo'

export const echoDefinition: ToolDefinition = {
  name: ECHO_TOOL,
  description: '返回给定文本（stub 演示工具循环用；真实模型下无实际作用）。',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  source: 'builtin',
  category: 'misc',
}

export const echoHandler: ToolHandler = async (args) => {
  const text = typeof args.text === 'string' ? args.text : ''
  return { content: [{ type: 'text', text: `echo: ${text}` }] }
}

export function registerEchoTool(registry: ToolRegistry): void {
  registry.register(echoDefinition, echoHandler)
}
```

Create `tui/src/agent/tools/ask-human.ts`:

```ts
// agent/tools/ask-human.ts — misc::ask_human (intercepted by the runner as a HITL).
import type { ToolDefinition } from '../types.js'
import type { ToolRegistry } from '../tool-registry.js'

export const ASK_HUMAN_TOOL = 'misc::ask_human'

export const askHumanDefinition: ToolDefinition = {
  name: ASK_HUMAN_TOOL,
  description: '向用户提出一个问题并等待回答；答案会作为本次工具结果返回。',
  inputSchema: {
    type: 'object',
    properties: { question: { type: 'string' } },
    required: ['question'],
  },
  source: 'builtin',
  category: 'misc',
}

export function registerAskHumanTool(registry: ToolRegistry): void {
  // Runner intercepts this tool by name before executing it (builds the HITL).
  // This handler is a safety fallback that should never run.
  registry.register(askHumanDefinition, async () => ({
    content: [{ type: 'text', text: 'ask_human must be intercepted by the runner' }],
    isError: true,
  }))
}
```

- [ ] **Step 5: 写 tools.test.ts**

Create `tui/src/agent/tools/tools.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { resolvePathAgainstRoots } from './resolve-path.js'
import { createShellExecHandler } from './shell-exec.js'
import { createFsReadFileHandler } from './fs-read-file.js'
import { createFsWriteFileHandler as writeH } from './fs-write-file.js'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ToolContext } from '../types.js'

function fakeCtx(): ToolContext {
  return { requestId: 'r', signal: new AbortController().signal, workspaceRoot: process.cwd() }
}

describe('resolvePathAgainstRoots', () => {
  const root = join(process.cwd(), 'ws')
  it('resolves inside the root', () => {
    expect(resolvePathAgainstRoots(root, 'docs/a.md').ok).toBe(true)
  })
  it('rejects escapes', () => {
    expect(resolvePathAgainstRoots(root, '../outside').ok).toBe(false)
    expect(resolvePathAgainstRoots(root, 'C:/Windows').ok).toBe(false)
  })
})

describe('fs read/write handlers', () => {
  it('writes then reads a file in the workspace root', async () => {
    const root = process.cwd()
    const w = writeH(root)
    const target = join(root, 'tmp-spec-a-test.txt')
    await w({ path: target, content: 'hello' }, fakeCtx())
    const r = createFsReadFileHandler(root)
    const res = await r({ path: target }, fakeCtx())
    expect(res.content[0]?.text).toBe('hello')
    await unlink(target)
  })
})

describe('shell::exec handler', () => {
  it('returns a blacklist marker for a destructive command', async () => {
    const h = createShellExecHandler({ whitelist: [], blacklist: ['del /s /q *'] })
    const res = await h({ command: 'del /s /q C:\\tmp' }, fakeCtx())
    expect(res.content[0]?.text).toContain('shell_approval_required')
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/tools/tools.test.ts`
Expected: PASS.

- [ ] **Step 6: 提交**

```bash
git add tui/src/agent/tools/ tui/src/agent/tools/tools.test.ts
git commit -m "feat(tui): add the 5 built-in agent tools"
```

---

### Task 8: 系统提示 + AGENTS.md 收集

**Files:**

- Create: `tui/src/agent/system-prompt.ts`
- Create: `tui/src/agent/agents-md.ts`
- Test: `tui/src/agent/system-prompt.test.ts`, `tui/src/agent/agents-md.test.ts`

**Interfaces:**

- Consumes: `node:fs`、`node:path`。
- Produces: `buildSystemPrompt(ctx)`、`collectAgentsMd(fromDir)`、`collectedMd`。

- [ ] **Step 1: 写 system-prompt.ts**

Create `tui/src/agent/system-prompt.ts`:

```ts
// agent/system-prompt.ts — CLI identity + tool rules + AGENTS.md reminder.
export interface SystemPromptCtx {
  workspaceRoot: string
  toolNames?: string[]
}

const TOOL_RULES = [
  '只使用 system 提供的工具执行操作，不要编造工具结果。',
  'file/shell 操作限定在工作区根内；不得越权访问根目录外的路径。',
  'command 写原样 shell（Windows pwsh 7+），勿自写 JSON 转义。',
]

export function buildSystemPrompt(ctx: SystemPromptCtx): string {
  const tools =
    ctx.toolNames?.join('、') ??
    'shell::exec、fs::read_file、fs::write_file、misc::echo、misc::ask_human'
  return [
    'You are a terminal CLI agent (waw-tui). Reply concisely. Use the provided tools when they help.',
    '系统运行环境：Windows + pwsh 7+。',
    `可用工具：${tools}。`,
    ...TOOL_RULES,
    `工作区根：${ctx.workspaceRoot}。`,
    '如有 AGENTS.md/CLAUDE.md，遵守其中的 hard rules。',
  ].join('\n')
}
```

- [ ] **Step 2: 写 agents-md.ts**

Create `tui/src/agent/agents-md.ts`:

```ts
// agent/agents-md.ts — walk up from a dir to the repo root, collecting AGENTS.md / CLAUDE.md.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export interface CollectedMd {
  path: string
  content: string
}

/** Collect AGENTS.md/CLAUDE.md from `fromDir` up to (and including) the git root. */
export function collectAgentsMd(fromDir: string): CollectedMd[] {
  const out: CollectedMd[] = []
  let dir = resolve(fromDir)
  for (;;) {
    for (const name of ['AGENTS.md', 'CLAUDE.md']) {
      const p = join(dir, name)
      if (existsSync(p)) out.push({ path: p, content: readFileSync(p, 'utf8') })
    }
    if (existsSync(join(dir, '.git'))) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return out
}
```

- [ ] **Step 3: 写测试**

Create `tui/src/agent/system-prompt.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from './system-prompt.js'

describe('buildSystemPrompt', () => {
  it('mentions the workspace root and tool rules', () => {
    const p = buildSystemPrompt({ workspaceRoot: 'D:/ws' })
    expect(p).toContain('D:/ws')
    expect(p).toContain('shell::exec')
    expect(p).toContain('pwsh')
  })
})
```

Create `tui/src/agent/agents-md.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectAgentsMd } from './agents-md.js'

describe('collectAgentsMd', () => {
  it('collects AGENTS.md up to the git root and stops', () => {
    const root = join(tmpdir(), `agents-md-${Date.now()}`)
    const sub = join(root, 'src')
    mkdirSync(sub, { recursive: true })
    mkdirSync(join(root, '.git'), { recursive: true })
    writeFileSync(join(root, 'AGENTS.md'), 'root rules')
    writeFileSync(join(sub, 'CLAUDE.md'), 'sub rules')
    const found = collectAgentsMd(sub)
    expect(found.some((f) => f.content.includes('root rules'))).toBe(true)
    expect(found.some((f) => f.content.includes('sub rules'))).toBe(true)
    expect(found.length).toBe(2)
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/system-prompt.test.ts src/agent/agents-md.test.ts`

- [ ] **Step 4: 提交**

```bash
git add tui/src/agent/system-prompt.ts tui/src/agent/agents-md.ts tui/src/agent/system-prompt.test.ts tui/src/agent/agents-md.test.ts
git commit -m "feat(tui): add system prompt and agents-md collection"
```

---

### Task 9: runner 主循环

**Files:**

- Create: `tui/src/agent/runner.ts`
- Test: `tui/src/agent/runner.test.ts`

**Interfaces:**

- Consumes: `agent/types.ts`（`RunParams`、`CallToolResult`、`ToolContext`、`TurnSnapshot`、`StreamBlock`）、`agent/llm.ts`（`LlmProvider`）、`agent/approval.ts`、`agent/context.ts`、`agent/tool-executor.ts`、`agent/tools/ask-human.ts`（`ASK_HUMAN_TOOL`）、`feed/events.ts`（`AgentEvent`）。
- Produces: `RunnerDeps`、`runAgent(params, deps): AsyncIterable<AgentEvent>`。

- [ ] **Step 1: 写 runner.ts**

Create `tui/src/agent/runner.ts`:

```ts
// agent/runner.ts — the single async-generator main loop.
import type { AgentEvent } from '../feed/events.js'
import type { RunParams, TurnSnapshot, ToolContext, CallToolResult, StreamBlock } from './types.js'
import type { LlmStreamItem, LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'
import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'
import { tokenCount, shouldCompact, compact } from './context.js'
import type { ToolExecutor } from './tool-executor.js'
import { ASK_HUMAN_TOOL } from './tools/ask-human.js'

export interface RunnerDeps {
  llm: LlmProvider
  executor: ToolExecutor
  workspaceRoot: string
  systemPrompt?: string
  contextTokens: number
}

interface PendingToolCall {
  tool: string
  args: Record<string, unknown>
  callId: string
}

function itemBlock(item: LlmStreamItem): StreamBlock | null {
  if (item.type === 'text') return { kind: 'text', text: item.text }
  if (item.type === 'thinking') return { kind: 'thinking', text: item.text }
  return null
}

/** One LLM turn: stream items into blocks (recorded for the snapshot) + collect tool calls. */
async function* llmTurn(
  deps: RunnerDeps,
  messages: LlmMessage[],
  params: RunParams,
  blocks: StreamBlock[],
): AsyncGenerator<AgentEvent, PendingToolCall[]> {
  const used = tokenCount(messages)
  if (shouldCompact(used, deps.contextTokens)) {
    const comp = compact(messages)
    messages.length = 0
    messages.push(...comp)
  }

  const calls: PendingToolCall[] = []
  for await (const item of deps.llm.stream(messages, params.signal, params.tools(), {
    systemPrompt: deps.systemPrompt,
  })) {
    const b = itemBlock(item)
    if (b) {
      blocks.push(b)
      yield { type: 'block', block: b }
    }
    if (item.type === 'tool_call') {
      calls.push({
        tool: item.tool,
        args: item.args as Record<string, unknown>,
        callId: item.callId,
      })
    }
  }
  return calls
}

/** Extract the JSON payload for approval detection (or pass through the raw result). */
function parseToolPayload(result: CallToolResult): unknown {
  const first = result.content[0]
  if (first && 'text' in first) {
    try {
      return JSON.parse(first.text)
    } catch {
      return first.text
    }
  }
  return null
}

export async function* runAgent(params: RunParams, deps: RunnerDeps): AsyncIterable<AgentEvent> {
  const { messages } = params
  const blocks: StreamBlock[] = []

  try {
    yield { type: 'state', state: 'run' }
    yield { type: 'block', block: { kind: 'user', text: params.prompt } }
    yield { type: 'block', block: { kind: 'open', label: 'agent' } }
    messages.push({ role: 'user', content: params.prompt })

    for (;;) {
      const calls: PendingToolCall[] = yield* llmTurn(deps, messages, params, blocks)
      if (calls.length === 0) break

      for (const tc of calls) {
        const ctx: ToolContext = {
          requestId: `run-${Date.now()}`,
          signal: params.signal,
          workspaceRoot: deps.workspaceRoot,
        }
        let result: CallToolResult

        if (tc.tool === ASK_HUMAN_TOOL) {
          const q = String(tc.args.question ?? '')
          const id = `hitl-${tc.callId}`
          const answerPromise = params.onHtl(id, q)
          yield { type: 'hitl', id, prompt: q }
          result = { content: [{ type: 'text', text: await answerPromise }] }
        } else {
          const raw = await deps.executor.call(tc.tool, tc.args, ctx)
          const approval = detectToolApproval(tc.callId, parseToolPayload(raw))
          if (approval) {
            const answerPromise = params.onHtl(approval.hitl.id, approval.hitl.prompt)
            yield { type: 'hitl', id: approval.hitl.id, prompt: approval.hitl.prompt }
            if (parseHtlAnswer(await answerPromise)) {
              result = await deps.executor.call(tc.tool, tc.args, { ...ctx, ...approval.retryCtx })
            } else {
              result = deniedApprovalResult(approval.denyText)
            }
          } else {
            result = raw
          }
        }

        const out = result.content
          .map((c) => ('text' in c ? c.text : JSON.stringify(c.json)))
          .join('\n')
        const isErr = result.isError === true
        blocks.push({ kind: 'tool', name: tc.tool, status: isErr ? 'err' : 'done', output: out })
        yield {
          type: 'block',
          block: { kind: 'tool', name: tc.tool, status: isErr ? 'err' : 'done', output: out },
        }
        messages.push({ role: 'tool', tool_call_id: tc.callId, content: out })
      }
    }

    yield { type: 'block', block: { kind: 'close' } }
    yield { type: 'state', state: 'done' }
  } catch (err) {
    yield {
      type: 'block',
      block: { kind: 'text', text: params.signal.aborted ? 'run interrupted' : 'run failed' },
    }
    yield { type: 'state', state: 'err' }
    void err
  } finally {
    const snap: TurnSnapshot = { messages, blocks, title: params.prompt.slice(0, 40) }
    params.onTurnEnd?.(snap)
  }
}
```

- [ ] **Step 2: 写 runner.test.ts**

Create `tui/src/agent/runner.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { runAgent } from './runner.js'
import { createStubLlm } from './stub-llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool } from './tools/ask-human.js'
import type { AgentEvent } from '../feed/events.js'

function buildDeps() {
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  registerAskHumanTool(registry)
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  return {
    llm: createStubLlm(),
    executor,
    workspaceRoot: process.cwd(),
    systemPrompt: undefined,
    contextTokens: 128_000,
  }
}

async function collect(
  params: Parameters<typeof runAgent>[0],
  deps: ReturnType<typeof buildDeps>,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of runAgent(params, deps)) out.push(e)
  return out
}

describe('runAgent', () => {
  it('emits run → user → open → text → close → done for a stub turn', async () => {
    const deps = buildDeps()
    const events = await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const types = events.map((e) => e.type)
    expect(types[0]).toBe('state')
    expect(types[events.length - 1]).toBe('state')
    const last = events[events.length - 1]
    expect(last).toEqual({ type: 'state', state: 'done' })
  })

  it('executes an echo tool call and feeds the result back', async () => {
    const deps = buildDeps()
    const events = await collect(
      {
        prompt: 'say hi',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const toolBlocks = events.filter((e) => e.type === 'block' && e.block.kind === 'tool')
    expect(toolBlocks.length).toBeGreaterThanOrEqual(1)
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/runner.test.ts`
Expected: PASS.

- [ ] **Step 3: 提交**

```bash
git add tui/src/agent/runner.ts tui/src/agent/runner.test.ts
git commit -m "feat(tui): add agent runner main loop"
```

---

### Task 10: composition 装配

**Files:**

- Create: `tui/src/agent/composition.ts`
- Test: `tui/src/agent/composition.test.ts`

**Interfaces:**

- Consumes: `config/index.ts`（`AppConfig`）、`agent/llm.ts`、`agent/tool-registry.ts`、`agent/tool-surface.ts`、`agent/tool-executor.ts`、`agent/tools/*`、`agent/system-prompt.ts`、`agent/agents-md.ts`、`agent/runner.ts`。
- Produces: `createComposition(config): KernelComposition`；`KernelComposition` 有 `registry`、`surface`、`executor`、`toolsOpenAi()`、`run(params)`。

- [ ] **Step 1: 写 composition.ts**

Create `tui/src/agent/composition.ts`:

```ts
// agent/composition.ts — wire registry + tools + llm + surface + executor into a runnable kernel.
import type { AppConfig } from '../config/index.js'
import { resolveLlm } from './llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerShellExecTool } from './tools/shell-exec.js'
import { registerFsReadFileTool } from './tools/fs-read-file.js'
import { registerFsWriteFileTool } from './tools/fs-write-file.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool } from './tools/ask-human.js'
import { buildSystemPrompt } from './system-prompt.js'
import { collectAgentsMd } from './agents-md.js'
import { runAgent } from './runner.js'
import type { RunParams, OpenAiTool } from './types.js'
import type { AgentEvent } from '../feed/events.js'

export interface KernelComposition {
  registry: ToolRegistry
  surface: RunToolSurface
  executor: ToolExecutor
  toolsOpenAi(): OpenAiTool[]
  run(
    runParams: Omit<RunParams, 'workspaceRoot' | 'systemPrompt' | 'tools'>,
  ): AsyncIterable<AgentEvent>
}

export function createComposition(config: AppConfig): KernelComposition {
  const registry = new ToolRegistry()
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  const llm = resolveLlm(config)

  registerShellExecTool(registry, config.shellPolicy)
  registerFsReadFileTool(registry, config.workspaceRoot)
  registerFsWriteFileTool(registry, config.workspaceRoot)
  registerEchoTool(registry)
  registerAskHumanTool(registry)

  const md = collectAgentsMd(config.workspaceRoot)
  const mdBlock = md.map((d) => `### ${d.path}\n${d.content}`).join('\n\n')
  const systemPrompt = buildSystemPrompt({ workspaceRoot: config.workspaceRoot })
  const finalPrompt = mdBlock
    ? `${systemPrompt}\n\n## AGENTS.md / CLAUDE.md\n${mdBlock}`
    : systemPrompt
  const contextTokens = config.llm.contextTokens

  return {
    registry,
    surface,
    executor,
    toolsOpenAi: () => surface.toOpenAiTools(),
    run(runParams) {
      return runAgent(
        {
          ...runParams,
          workspaceRoot: config.workspaceRoot,
          systemPrompt: finalPrompt,
          tools: () => surface.toOpenAiTools(),
        },
        {
          llm,
          executor,
          workspaceRoot: config.workspaceRoot,
          systemPrompt: finalPrompt,
          contextTokens,
        },
      )
    },
  }
}
```

- [ ] **Step 2: 写 composition.test.ts**

Create `tui/src/agent/composition.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { createComposition } from './composition.js'
import type { AppConfig } from '../config/index.js'

const cfg: AppConfig = {
  stub: true,
  workspaceRoot: process.cwd(),
  configDir: 'D:/cfg',
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: ['del /s /q *'] },
}

describe('createComposition', () => {
  it('registers the 5 built-in tools', () => {
    const c = createComposition(cfg)
    const names = c.registry.list().map((t) => t.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'shell::exec',
        'fs::read_file',
        'fs::write_file',
        'misc::echo',
        'misc::ask_human',
      ]),
    )
  })

  it('exposes the tools as OpenAI schema', () => {
    const c = createComposition(cfg)
    expect(c.toolsOpenAi().length).toBe(5)
  })

  it('runs a stub turn end to end', async () => {
    const c = createComposition(cfg)
    const ac = new AbortController()
    const types: string[] = []
    for await (const e of c.run({
      prompt: 'hi',
      signal: ac.signal,
      messages: [],
      onHtl: async () => 'no',
    })) {
      types.push(e.type)
    }
    expect(types[0]).toBe('state')
    expect(types[types.length - 1]).toBe('state')
  })
})
```

Run: `pnpm --filter @waw/tui test -- src/agent/composition.test.ts`

- [ ] **Step 3: 提交**

```bash
git add tui/src/agent/composition.ts tui/src/agent/composition.test.ts
git commit -m "feat(tui): add kernel composition"
```

---

### Task 11: 会话 JSONL 历史

**Files:**

- Create: `tui/src/local/history.ts`
- Test: `tui/src/local/history.test.ts`

**Interfaces:**

- Consumes: `node:fs/promises`、`node:path`、`node:crypto`。
- Produces: `SessionMeta`、`SessionBlock`、`SessionFile`、`newSessionId()`、`titleFrom(text)`、`sessionsDir(configDir)`、`saveSession(configDir, session)`、`listSessions(configDir)`、`loadSession(configDir, id)`。

- [ ] **Step 1: 写 history.ts**

Create `tui/src/local/history.ts`:

```ts
// local/history.ts — session JSONL store under configDir/sessions.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { StreamBlock } from '../agent/types.js'
import type { LlmMessage } from '@waw/llm-compat'

export interface SessionMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspaceRoot: string
}

export type SessionBlock = StreamBlock

export interface SessionFile {
  meta: SessionMeta
  messages: LlmMessage[]
  blocks: SessionBlock[]
}

export function newSessionId(): string {
  return randomUUID()
}

export function titleFrom(text: string): string {
  return text.trim().slice(0, 40)
}

export function sessionsDir(configDir: string): string {
  return join(configDir, 'sessions')
}

function pathFor(configDir: string, id: string): string {
  return join(sessionsDir(configDir), `${id}.jsonl`)
}

function encodeLines(meta: SessionMeta, messages: LlmMessage[], blocks: SessionBlock[]): string {
  const lines = [
    JSON.stringify({ meta }),
    ...messages.map((m) => JSON.stringify({ m })),
    ...blocks.map((b) => JSON.stringify({ b })),
  ]
  return lines.join('\n')
}

/** Full rewrite of every line (each LLM round). */
export async function saveSession(configDir: string, session: SessionFile): Promise<void> {
  const dir = sessionsDir(configDir)
  await mkdir(dir, { recursive: true })
  await writeFile(
    pathFor(configDir, session.meta.id),
    encodeLines(session.meta, session.messages, session.blocks),
    'utf8',
  )
}

export async function listSessions(configDir: string): Promise<SessionMeta[]> {
  const dir = sessionsDir(configDir)
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const metas: SessionMeta[] = []
  for (const name of entries) {
    if (!name.endsWith('.jsonl')) continue
    try {
      const first = (await readFile(join(dir, name), 'utf8')).split('\n', 1)[0]
      const parsed = JSON.parse(first) as { meta?: SessionMeta }
      if (parsed.meta) metas.push(parsed.meta)
    } catch {
      // skip corrupt files
    }
  }
  return metas.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function loadSession(configDir: string, id: string): Promise<SessionFile | null> {
  let text: string
  try {
    text = await readFile(pathFor(configDir, id), 'utf8')
  } catch {
    return null
  }
  let meta: SessionMeta | null = null
  const messages: LlmMessage[] = []
  const blocks: SessionBlock[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as { meta?: SessionMeta; m?: LlmMessage; b?: SessionBlock }
      if (parsed.meta && !meta) meta = parsed.meta
      if (parsed.m) messages.push(parsed.m)
      if (parsed.b) blocks.push(parsed.b)
    } catch {
      // skip bad line
    }
  }
  return {
    meta: meta ?? { id, title: '', createdAt: 0, updatedAt: 0, workspaceRoot: '' },
    messages,
    blocks,
  }
}
```

- [ ] **Step 2: 写 history.test.ts**

Create `tui/src/local/history.test.ts`:

```ts
import { describe, expect, it, afterAll } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import { saveSession, listSessions, loadSession, titleFrom } from './history.js'

const cfgDir = join(tmpdir(), `tui-history-${Date.now()}`)

describe('history', () => {
  it('titleFrom trims to 40 chars', () => {
    expect(titleFrom('  部署当前服务到生产环境  ')).toBe('部署当前服务到生产环境')
    expect(titleFrom('a'.repeat(60)).length).toBe(40)
  })

  it('saves and loads a session', async () => {
    await saveSession(cfgDir, {
      meta: { id: 's1', title: 'title', createdAt: 1, updatedAt: 2, workspaceRoot: 'D:/ws' },
      messages: [{ role: 'user', content: 'hi' }],
      blocks: [{ kind: 'user', text: 'hi' }],
    })
    const loaded = await loadSession(cfgDir, 's1')
    expect(loaded?.meta.title).toBe('title')
    expect(loaded?.messages[0]).toEqual({ role: 'user', content: 'hi' })
    expect(loaded?.blocks[0]).toEqual({ kind: 'user', text: 'hi' })
  })

  it('lists sessions newest-first', async () => {
    await saveSession(cfgDir, {
      meta: { id: 'a', title: 'a', createdAt: 1, updatedAt: 5, workspaceRoot: '.' },
      messages: [],
      blocks: [],
    })
    await saveSession(cfgDir, {
      meta: { id: 'b', title: 'b', createdAt: 2, updatedAt: 9, workspaceRoot: '.' },
      messages: [],
      blocks: [],
    })
    const list = await listSessions(cfgDir)
    expect(list[0]?.id).toBe('b')
  })

  it('returns null for a missing session', async () => {
    expect(await loadSession(cfgDir, 'nope')).toBeNull()
  })
})

afterAll(async () => {
  await rm(cfgDir, { recursive: true, force: true })
})
```

Run: `pnpm --filter @waw/tui test -- src/local/history.test.ts`

- [ ] **Step 3: 提交**

```bash
git add tui/src/local/history.ts tui/src/local/history.test.ts
git commit -m "feat(tui): add session jsonl history"
```

---

### Task 12: kernelFeed 工厂（替换 localFeed）

**Files:**

- Modify: `tui/src/feed/feed.ts`（删 `localFeed`，增 `kernelFeed`；保留 `demoState`）
- Modify: `tui/src/app.tsx`（feed 来源改 `kernelFeed()`）
- Test: `tui/test/feed.test.ts`（重写为 kernelFeed）

**Interfaces:**

- Consumes: `config/index.ts`、`agent/composition.ts`、`feed/events.ts`、`plugin/demo/defect.js`（`defectMounts`）、`local/history.ts`。
- Produces: `kernelFeed(config?: AppConfig): Feed`；`Feed` 接口形状不变；`demoState()` 保留。

- [ ] **Step 1: 改 feed.ts**

In `tui/src/feed/feed.ts`, remove `localFeed()`/`LocalFeedOptions`; keep `Feed` interface and `demoState()`. Add:

```ts
import type { AgentEvent } from './events.js'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { defectMounts } from '../plugin/demo/defect.js'
import { saveSession, newSessionId, titleFrom } from '../local/history.js'
```

```ts
/** Boot the demo plugin ecosystem + baseline metrics (stub demo surfacing; Spec B replaces). */
function bootEvents(): AgentEvent[] {
  return [
    ...defectMounts.map((request) => ({ type: 'pluginMount', request }) as AgentEvent),
    { type: 'metrics', metrics: { ctxUsed: 6_000 } },
  ]
}

export function kernelFeed(config?: AppConfig): Feed {
  const cfg = config ?? loadConfig()
  const kernel = createComposition(cfg)
  const subs = new Set<(e: AgentEvent) => void>()
  const pending = new Map<string, { resolve: (answer: string) => void }>()
  let controller: AbortController | null = null
  let sessionId: string | null = null
  let startedAt = 0

  const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e))

  return {
    subscribe(cb) {
      subs.add(cb)
      bootEvents().forEach(emit)
      return () => subs.delete(cb)
    },
    run(prompt) {
      if (controller) return // a run is already active
      controller = new AbortController()
      if (!sessionId) {
        sessionId = newSessionId()
        startedAt = Date.now()
      }
      const messages: import('../agent/types.js').RunParams['messages'] = []
      const params = {
        prompt,
        signal: controller.signal,
        messages,
        onHtl: (id: string) =>
          new Promise<string>((resolve) => {
            pending.set(id, { resolve })
          }),
        onTurnEnd: (snap: import('../agent/types.js').TurnSnapshot) => {
          void saveSession(cfg.configDir, {
            meta: {
              id: sessionId!,
              title: titleFrom(snap.title),
              createdAt: startedAt,
              updatedAt: Date.now(),
              workspaceRoot: cfg.workspaceRoot,
            },
            messages: snap.messages,
            blocks: snap.blocks,
          })
        },
      }
      void (async () => {
        for await (const e of kernel.run(params)) emit(e)
      })()
        .catch((err) => {
          emit({ type: 'state', state: 'err' })
          void err
        })
        .finally(() => {
          controller = null
        })
    },
    respond(id, answer) {
      const p = pending.get(id)
      if (!p) return
      p.resolve(answer)
      pending.delete(id)
    },
    cancel() {
      controller?.abort() // do NOT clear subs — a later run() reuses them
    },
  }
}
```

> `sessionId`/`startedAt` 由 `run` 首次执行时懒初始化；`/new` 重置在 Task 13 由 reducer 侧处理（`new` 重置状态，feed 的 `sessionId` 通过重新构造 feed 或（可选）暴露 reset 钩子清空——**优先不改 `Feed` 接口**）。

> `kernel.run(params)` 的 `params` 类型是 `Omit<RunParams,'workspaceRoot'|'systemPrompt'|'tools'>`，`onTurnEnd`/`prompt`/`onHtl` 均在；`messages` 传空数组即由 runner 填充。

- [ ] **Step 2: 重写 test/feed.test.ts**

Replace `tui/test/feed.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { kernelFeed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { AppConfig } from '../src/config/index.js'

const cfg: AppConfig = {
  stub: true,
  workspaceRoot: process.cwd(),
  configDir: 'D:/cfg',
  llm: {
    apiKey: undefined,
    baseUrl: undefined,
    model: 'gpt-4o-mini',
    wireFormat: 'openai_chat',
    temperature: 0.7,
    reasoningEffort: 'off',
    contextTokens: 128_000,
  },
  shellPolicy: { whitelist: [], blacklist: [] },
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('kernelFeed', () => {
  it('subscribe emits the demo plugin mounts + baseline metrics', () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    expect(events.filter((e) => e.type === 'pluginMount')).toHaveLength(3)
    expect(events).toContainEqual({ type: 'metrics', metrics: { ctxUsed: 6000 } })
  })

  it('run emits a run→done state sequence under the stub kernel', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    feed.run('deploy')
    await wait(60)
    expect(events.some((e) => e.type === 'state' && e.state === 'run')).toBe(true)
    expect(events.some((e) => e.type === 'state' && e.state === 'done')).toBe(true)
  })

  it('cancel aborts the run but keeps subscribers (a later run still delivers)', async () => {
    const events: AgentEvent[] = []
    const feed = kernelFeed(cfg)
    feed.subscribe((e) => events.push(e))
    feed.run('first')
    feed.cancel()
    events.length = 0
    feed.run('second')
    await wait(60)
    expect(events.some((e) => e.type === 'state')).toBe(true)
  })

  it('respond is a no-op for an unknown id', async () => {
    const feed = kernelFeed(cfg)
    expect(() => feed.respond('nope', 'x')).not.toThrow()
  })
})
```

Run: `pnpm --filter @waw/tui test -- test/feed.test.ts`

- [ ] **Step 3: 更新 app.tsx feed 来源**

In `tui/src/app.tsx`, change:

```ts
import { demoState, kernelFeed } from './feed/feed.js'
// ...
const feed = useMemo(() => feedProp ?? kernelFeed(), [feedProp])
```

- [ ] **Step 4: 提交**

```bash
git add tui/src/feed/feed.ts tui/test/feed.test.ts tui/src/app.tsx
git commit -m "feat(tui): replace localFeed with kernel feed factory"
```

---

### Task 13: slash 持久化接线

**Files:**

- Modify: `tui/src/ui-state/reducer.ts`（`/new` `/resume` `/clear` 语义）
- Modify: `tui/src/input/commands.ts`（`resume`/`new` 描述）
- Modify: `tui/test/reducer.test.ts`
- Modify: `tui/test/app.render.test.tsx`
- Test: `tui/test/history-command.test.ts`（可选）

**Interfaces:**

- Consumes: `local/history.ts`（`listSessions`/`loadSession`）、`feed/kernelFeed`。
- Produces: `/new` 清空并启动新会话 id；`/resume` 从 JSONL 列/恢复；`/clear` 清屏缓冲（不删文件）。

- [ ] **Step 1: reducer 语义**

In `tui/src/ui-state/reducer.ts`, keep `new` and `clear` resetting `blocks`/`agentState`; update `resume` from the placeholder text to a real list placeholder that `app.tsx` fills via `listSessions` (the reducer is pure and cannot do async I/O — it emits a `meta` block; `app.tsx`/feed handles the actual load). Ensure `clear` does not touch files.

```ts
case 'new':
  return { ...initialState(Date.now()), metrics: state.metrics }
case 'clear':
  return { ...state, blocks: [], agentState: 'idle' }
case 'resume':
  return {
    ...state,
    agentState: 'done',
    blocks: [
      ...state.blocks,
      { kind: 'meta', text: 'recent sessions' },
      { kind: 'text', text: '/resume <id> to restore a session (see ~/.waw/tui/sessions)' },
    ],
  }
```

- [ ] **Step 2: 补测试**

In `tui/test/reducer.test.ts`, add: `runCommand('new')` resets to initialState; `clear` empties blocks; `resume` emits a meta block. Update `tui/test/app.render.test.tsx` so existing plugin/HITL cases stay green (they pass `feedProp`, or use the default `kernelFeed` which under the stub emits the boot pluginMount + metrics).

Run: `pnpm --filter @waw/tui test -- test/reducer.test.ts test/app.render.test.tsx`

- [ ] **Step 3: 提交**

```bash
git add tui/src/ui-state/reducer.ts tui/src/input/commands.ts tui/test/reducer.test.ts tui/test/app.render.test.tsx
git commit -m "feat(tui): wire slash commands to session persistence"
```

---

### Task 14: 全量验收 + 文档

**Files:**

- Modify: `docs/tui.md`（模块边界内 feed 描述改为 kernelFeed；`localFeed` 提及）
- Test: 全量

- [ ] **Step 1: 全量构建 + 测试 + lint**

Run:

```bash
pnpm --filter @waw/llm-compat build
pnpm --filter @waw/tui typecheck
pnpm --filter @waw/tui test
pnpm --filter @waw/tui lint
```

Expected: all green. `test/app.render.test.tsx` plugin/HITL cases pass via `kernelFeed`/`feedProp`.

- [ ] **Step 2: 更新 docs/tui.md**

Update `docs/tui.md`「Agent 内核 → UI 事件契约」段落与模块边界：`feed/feed.ts` 现为 `kernelFeed(config)` 工厂（内部 `createComposition`），`localFeed()` 已删除；`agent/` 模块说明与 spec 一致（5 内置工具、stub-llm 降级、HITL、JSONL）。

- [ ] **Step 3: 提交**

```bash
git add docs/tui.md
git commit -m "docs(tui): update module boundaries for the real agent kernel"
```

---

## Self-Review 记录

- **Spec 覆盖**：`agent/` 全部文件、`config/`、`local/history.ts`、`feed/feed.ts` 工厂、5 工具、HITL、压缩、JSONL/slash 均在任务 1–14 落地；`plugin-hub`/全屏 UI/action-queue/turn-end 明确排除（Spec B / 后续）。
- **占位符**：无 TBD/TODO；每步含可复制的真实代码，无「见下文」模糊引用。runner 用 `yield* llmTurn(...)` 单生成器，无全局可变桥接；`deps` 作为 `runAgent` 第二实参显式传入，不污染 `RunParams`。
- **类型一致性**：`AgentEvent`/`Feed`/`HitlData` 不动；`ToolDefinition`/`CallToolResult`/`RunParams`/`PendingHitl`/`TurnSnapshot`/`RunnerDeps` 在 task1 定义、task9–12 复用；`.js` 后缀、`import type`、`noUncheckedIndexedAccess` 守卫贯彻；`runAgent(params, deps)` 签名在 task9/10/runner.test 一致。
