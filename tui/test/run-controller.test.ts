// RunController 测试：FakeRunner 驱动 —— 命令分流 / run 启动 / busy 入队 /
// 中断 / HITL 桥 / persist 落盘 / bootstrap 恢复最近会话。
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { AgentStreamEvent, McpHubConfig, PendingHitl } from '@waw/shared-types'
import type { AgentComposition } from '../src/agent/composition.js'
import type { RunParams } from '../src/agent/runner.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { SessionToolDisableStore } from '../src/agent/tools/session-tool-disables.js'
import { registerEchoTool } from '../src/agent/tools/echo.tool.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'
import { PluginHubService } from '../src/agent/plugin-hub/plugin-hub.js'
import { PluginHubStore } from '../src/agent/plugin-hub/plugin-hub-store.js'
import { McpConnection, type McpServerConfig } from '../src/agent/mcp/mcp-client.js'
import { saveSession, newSessionMeta } from '../src/local/history.js'
import type { TuiConfig } from '../src/config/env.js'
import { layerLogger } from '../src/logging/index.js'
import { resetChatStoreForTest, useChatStore } from '../src/state/chat-store.js'
import { RunController } from '../src/state/run-controller.js'

const tmpRoot = mkdtempSync(path.join(tmpdir(), 'waw-tui-runctl-'))
afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true })
})

/** 可控假 runner：记录 run 参数 + 按脚本产事件；脚本可挂起等 abort 或 onHtl。
 * 事件驱动（emit 唤醒迭代），不忙等——避免微任务风暴饿死事件循环。 */
class FakeRunner {
  readonly runs: RunParams[] = []
  private queue: AgentStreamEvent[] = []
  private wake: (() => void) | null = null

  constructor(
    private readonly script: (
      params: RunParams,
      emit: (event: AgentStreamEvent) => void,
    ) => Promise<void>,
  ) {}

  private emit = (event: AgentStreamEvent): void => {
    this.queue.push(event)
    this.wake?.()
    this.wake = null
  }

  async *run(params: RunParams): AsyncIterable<AgentStreamEvent> {
    this.runs.push(params)
    let done = false
    let scriptError: unknown = null
    const scriptPromise = this.script(params, this.emit).then(
      () => {
        done = true
        this.wake?.()
        this.wake = null
      },
      (err: unknown) => {
        // script 抛错：唤醒迭代并携带错误，使 run 生成器向调用方抛出
        scriptError = err
        done = true
        this.wake?.()
        this.wake = null
      },
    )
    for (;;) {
      while (this.queue.length > 0) yield this.queue.shift()!
      if (done) break
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
    }
    if (scriptError) throw scriptError
    await scriptPromise
  }
}

function makeComposition(script: FakeRunner['script']): AgentComposition {
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  const hub = new PluginHubService(
    registry,
    new PluginHubStore(path.join(tmpRoot, 'plugins.json')),
    { installDir: path.join(tmpRoot, 'plugins'), log: layerLogger('test', 'test', 'basic') },
  )
  return {
    registry,
    runner: new FakeRunner(script) as never,
    llm: null,
    shellConfig: { policy: 'ask' },
    workspaceRoot: 'D:/ws',
    buildSystemPrompt: () => 'SYS',
    toolDisables: new SessionToolDisableStore(),
    pluginHub: hub,
    toolSurface: new RunToolSurface(registry, hub),
  }
}

function makeConfig(dir: string): TuiConfig {
  return {
    configDir: dir,
    sessionsDir: path.join(dir, 'sessions'),
    workspaceRoot: 'D:/ws',
    logFile: '',
    llm: undefined,
    plugins: {
      storePath: path.join(dir, 'plugins.json'),
      installDir: path.join(dir, 'plugins'),
      envMcpServers: [],
    },
  }
}

function lastSystemText(): string | undefined {
  const blocks = useChatStore.getState().finalized
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i]
    if (b?.kind === 'system') return b.text
  }
  return undefined
}

let dirSeq = 0
function freshDir(): string {
  dirSeq += 1
  return path.join(tmpRoot, `case-${dirSeq}`)
}

beforeEach(() => {
  resetChatStoreForTest()
})

describe('bootstrap', () => {
  it('无历史会话：新建会话 + stub 警示 + 工具/LLM 元信息注入', async () => {
    const config = makeConfig(freshDir())
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      config,
    )
    await controller.bootstrap()
    const state = useChatStore.getState()
    expect(state.llmMeta).toMatchObject({ model: 'stub-llm', stub: true })
    expect(state.tools['misc::echo']).toBeTruthy()
    expect(lastSystemText()).toContain('stub demo mode')
  })

  it('bootstrap 末尾刷新 pluginSummary（空 hub：plugins 0 计数 + ⧉ 0/∞ + tools=1）', async () => {
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      makeConfig(freshDir()),
    )
    await controller.bootstrap()
    expect(useChatStore.getState().pluginSummary).toEqual({
      connected: 0,
      idle: 0,
      error: 0,
      loaded: 0,
      maxLoaded: Number.POSITIVE_INFINITY,
      toolCount: 1,
    })
  })

  it('有历史会话：恢复最近一条并 hydrate 快照', async () => {
    const config = makeConfig(freshDir())
    const meta = newSessionMeta('D:/ws', '旧会话')
    saveSession(config.sessionsDir, meta.id, [
      { role: 'user', content: '历史问题' },
      { role: 'assistant', content: '历史回答' },
    ])
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      config,
    )
    await controller.bootstrap()
    const state = useChatStore.getState()
    expect(state.hydrated).toBe(true)
    // 快照在前，恢复提示 + stub 警示两条 system 随后
    expect(state.finalized.map((b) => b.kind).slice(0, 2)).toEqual(['user', 'agent'])
    expect(state.finalized.filter((b) => b.kind === 'system')).toHaveLength(2)
    expect(
      state.finalized.some((b) => b.kind === 'system' && b.text.includes('Resumed latest session')),
    ).toBe(true)
  })
})

describe('send：命令分流（不触发 run）', () => {
  it('/help 落帮助文本（含 /resume /tools）', async () => {
    const composition = makeComposition(() => Promise.resolve())
    const controller = new RunController(composition, makeConfig(freshDir()))
    await controller.send('/help')
    expect(lastSystemText()).toContain('/resume')
    expect(lastSystemText()).toContain('/tools')
    expect((composition.runner as unknown as FakeRunner).runs).toHaveLength(0)
  })

  it('/tools 打开面板（不再平铺文本）并装配工具段', async () => {
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      makeConfig(freshDir()),
    )
    await controller.send('/tools')
    const state = useChatStore.getState()
    expect(state.hubOpen).toBe(true)
    expect(state.hubEntries.some((e) => e.kind === 'tool' && e.name === 'misc::echo')).toBe(true)
    // 旧平铺文本不再是 /tools 行为：无 Available tools 回执
    expect(
      state.finalized.every((b) => !(b.kind === 'system' && b.text.includes('Available tools'))),
    ).toBe(true)
  })

  it('/hub 别名同样打开面板', async () => {
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      makeConfig(freshDir()),
    )
    await controller.send('/hub')
    const state = useChatStore.getState()
    expect(state.hubOpen).toBe(true)
    expect(state.hubEntries.some((e) => e.kind === 'tool' && e.name === 'misc::echo')).toBe(true)
  })

  it('未知命令提示', async () => {
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      makeConfig(freshDir()),
    )
    await controller.send('/foo')
    expect(lastSystemText()).toContain('Unknown command')
  })
})

describe('send：普通消息开 run', () => {
  it('user 块 + runStarted + 事件 dispatch + onMessagesUpdate 落盘', async () => {
    const config = makeConfig(freshDir())
    let persisted: number | undefined
    const composition = makeComposition(async (params, emit) => {
      // 模拟真实 runner 的 notify 语义：消息更新即触发 onMessagesUpdate（persist 靠它）
      params.onMessagesUpdate?.([{ role: 'user', content: '你好' }])
      emit({ type: 'token', text: '回答', requestId: 'r' })
      persisted = params.onMessagesUpdate ? 1 : 0
      emit({ type: 'done', requestId: 'r' })
    })
    const controller = new RunController(composition, config)
    await controller.send('你好')
    const state = useChatStore.getState()
    expect(state.busy).toBe(false)
    // 未 bootstrap 的防御分支先建会话（静默，无播报）再落用户块
    const kinds = state.finalized.map((b) => b.kind)
    expect(kinds).toEqual(['user', 'agent'])
    // persist 钩子存在且会话文件已落盘
    expect(persisted).toBe(1)
    const runParams = (composition.runner as unknown as FakeRunner).runs[0]!
    expect(runParams.history).toEqual([])
    expect(runParams.tools).toBeInstanceOf(Function)
    const files = readdirSync(config.sessionsDir).filter((f) => f.endsWith('.jsonl'))
    expect(files.length).toBeGreaterThanOrEqual(1)
  })

  it('runner 抛错 → TUI 报错（pushSystem error）+ busy=false + 不 rethrow', async () => {
    const composition = makeComposition(async () => {
      throw new Error('LLM 流中断：connection reset')
    })
    const controller = new RunController(composition, makeConfig(freshDir()))
    await controller.bootstrap()
    await controller.send('你好')
    const state = useChatStore.getState()
    // catch 消化异常 → 不产生 unhandledRejection；清理已由 finally 完成
    expect(state.busy).toBe(false)
    // 注意：bootstrap 的 stub 警示也是 level 'error'，故按文本前缀匹配 run-failed 块
    const errBlock = state.finalized.find(
      (b) => b.kind === 'system' && typeof b.text === 'string' && b.text.startsWith('run failed'),
    )
    expect(errBlock).toBeDefined()
    expect((errBlock as { text: string }).text).toContain('run failed: LLM 流中断')
  })

  it('run 结束后 pluginSummary 仍填充（刷新点：startRun finally）', async () => {
    const composition = makeComposition(async (params, emit) => {
      emit({ type: 'token', text: 'x', requestId: 'r' })
      emit({ type: 'done', requestId: 'r' })
    })
    const controller = new RunController(composition, makeConfig(freshDir()))
    await controller.bootstrap()
    expect(useChatStore.getState().pluginSummary).not.toBeNull()
    await controller.send('hi')
    expect(useChatStore.getState().pluginSummary).not.toBeNull()
    expect(useChatStore.getState().pluginSummary?.toolCount).toBe(1)
  })

  it('busy 时第二条消息入队（不直接开 run）', async () => {
    const composition = makeComposition(async (params, emit) => {
      emit({ type: 'token', text: 'x', requestId: 'r' })
      await new Promise<void>((resolve) => {
        params.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      emit({ type: 'interrupted', requestId: 'r' })
    })
    const controller = new RunController(composition, makeConfig(freshDir()))
    const first = controller.send('第一条')
    // 等第一条真正进入 busy
    for (let i = 0; i < 50 && !useChatStore.getState().busy; i += 1) {
      await new Promise((r) => setImmediate(r))
    }
    expect(useChatStore.getState().busy).toBe(true)
    await controller.send('插队消息')
    expect(lastSystemText()).toContain('Queued')
    expect((composition.runner as unknown as FakeRunner).runs).toHaveLength(1)
    controller.interrupt()
    await first
    expect(useChatStore.getState().busy).toBe(false)
  })
})

describe('HITL 桥', () => {
  it('runner 产 human_in_the_loop 后 respondHitl 解锁 onHtl', async () => {
    const composition = makeComposition(async (params, emit) => {
      emit({
        type: 'human_in_the_loop',
        callId: 'h1',
        prompt: '允许执行？',
        requestId: 'r',
        kind: 'shell_approval',
      })
      const answer = await params.onHtl!({
        callId: 'h1',
        prompt: '允许执行？',
        kind: 'shell_approval',
      } as PendingHitl)
      emit({
        type: 'tool_result',
        callId: 'h1',
        result: { content: [{ type: 'text', text: answer }] },
        requestId: 'r',
      })
      emit({ type: 'done', requestId: 'r' })
    })
    const controller = new RunController(composition, makeConfig(freshDir()))
    const runPromise = controller.send('跑个命令')
    // 等 activeHitl 挂起
    for (let i = 0; i < 50 && !useChatStore.getState().activeHitl; i += 1) {
      await new Promise((r) => setImmediate(r))
    }
    expect(useChatStore.getState().activeHitl?.command).toBeUndefined()
    controller.respondHitl('approved')
    await runPromise
    const state = useChatStore.getState()
    expect(state.activeHitl).toBeNull()
    const hitlBlocks = state.finalized.filter((b) => b.kind === 'hitl')
    expect(hitlBlocks).toHaveLength(1)
    expect((hitlBlocks[0] as { answer?: string }).answer).toBe('approved')
  })
})

const log = layerLogger('test', 'test', 'basic')

/** 假 MCP 连接：InMemoryTransport 直连注册 greet 工具（不拉真进程） */
async function fakeConn(
  reg: ToolRegistry,
  cfg: McpServerConfig,
  pluginId: string,
): Promise<McpConnection> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  const server = new McpServer({ name: cfg.name, version: '1.0.0' })
  server.registerTool(
    'greet',
    { description: 'greet', inputSchema: { name: z.string() } },
    async ({ name }) => ({ content: [{ type: 'text' as const, text: `hi ${name}` }] }),
  )
  await server.connect(serverT)
  const conn = new McpConnection(cfg, log)
  await conn.connect(clientT)
  await conn.registerTo(reg, pluginId, cfg.name)
  return conn
}

function makeHubComposition(): {
  composition: AgentComposition
  hub: PluginHubService
  dir: string
} {
  const dir = freshDir()
  mkdirSync(dir, { recursive: true })
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  const hub = new PluginHubService(registry, new PluginHubStore(path.join(dir, 'plugins.json')), {
    installDir: path.join(dir, 'plugins'),
    log: layerLogger('test', 'test', 'basic'),
    connectFn: fakeConn,
  })
  return {
    composition: {
      registry,
      runner: new FakeRunner(() => Promise.resolve()) as never,
      llm: null,
      shellConfig: { policy: 'ask' },
      workspaceRoot: 'D:/ws',
      buildSystemPrompt: () => 'SYS',
      toolDisables: new SessionToolDisableStore(),
      pluginHub: hub,
      toolSurface: new RunToolSurface(registry, hub),
    },
    hub,
    dir,
  }
}

async function openPanelWithPlugin(): Promise<{
  composition: AgentComposition
  hub: PluginHubService
  controller: RunController
  pluginId: string
  pluginIdx: number
}> {
  const { composition, hub, dir } = makeHubComposition()
  const installed = await hub.installLocalDir(dir, { name: 'demo' })
  const controller = new RunController(composition, makeConfig(dir))
  await controller.bootstrap()
  await controller.send('/tools')
  const pluginIdx = useChatStore.getState().hubEntries.findIndex((e) => e.kind === 'plugin')
  return { composition, hub, controller, pluginId: installed.id, pluginIdx }
}

describe('hub 面板动作（composition 真实 hub + 临时目录）', () => {
  it('load：hub 拉起 + 回执 + 面板刷新 loaded 态', async () => {
    const { hub, controller, pluginId, pluginIdx } = await openPanelWithPlugin()
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'load' })
    expect(lastSystemText()).toBe('loaded demo')
    expect(hub.isLoaded(pluginId)).toBe(true)
    expect(useChatStore.getState().hubEntries.find((e) => e.kind === 'plugin')?.loaded).toBe(true)
  })

  it('hub 动作后 pluginSummary 刷新：load → connected/loaded +1；remove → 归零', async () => {
    const { controller, pluginIdx } = await openPanelWithPlugin()
    expect(useChatStore.getState().pluginSummary).toMatchObject({
      connected: 0,
      loaded: 0,
      toolCount: 1,
    })
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'load' })
    expect(useChatStore.getState().pluginSummary).toMatchObject({
      connected: 1,
      idle: 0,
      error: 0,
      loaded: 1,
    })
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'remove' })
    expect(useChatStore.getState().pluginSummary).toMatchObject({
      connected: 0,
      idle: 0,
      error: 0,
      loaded: 0,
    })
  })

  it('已 loaded 再 load：回执 already loaded（幂等）', async () => {
    const { hub, controller, pluginId, pluginIdx } = await openPanelWithPlugin()
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'load' })
    await controller.hubAction({ type: 'load' })
    expect(lastSystemText()).toBe('already loaded demo')
    expect(hub.isLoaded(pluginId)).toBe(true)
  })

  it('reload：重连 + 回执', async () => {
    const { hub, controller, pluginId, pluginIdx } = await openPanelWithPlugin()
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'load' })
    await controller.hubAction({ type: 'reload' })
    expect(lastSystemText()).toBe('reloaded demo')
    expect(hub.isLoaded(pluginId)).toBe(true)
  })

  it('remove：卸载 + 回执 + 面板插件段清空', async () => {
    const { hub, controller, pluginId, pluginIdx } = await openPanelWithPlugin()
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'remove' })
    expect(lastSystemText()).toBe('uninstalled demo')
    expect(hub.get(pluginId)).toBeUndefined()
    expect(useChatStore.getState().hubEntries.some((e) => e.kind === 'plugin')).toBe(false)
  })

  it('disable/enable：会话禁用名单 + 回执 + 面板状态刷新', async () => {
    const { composition, controller } = await openPanelWithPlugin()
    const entries = useChatStore.getState().hubEntries
    const echoIdx = entries.findIndex((e) => e.kind === 'tool' && e.name === 'misc::echo')
    useChatStore.setState({ hubSelection: echoIdx })
    await controller.hubAction({ type: 'disable' })
    expect(lastSystemText()).toBe('disabled misc::echo')
    const sid = (controller as unknown as { sessionId: string | null }).sessionId
    expect(composition.toolDisables.list(sid ?? '')).toContain('misc::echo')
    const afterDisable = useChatStore
      .getState()
      .hubEntries.find((e) => e.kind === 'tool' && e.name === 'misc::echo')
    expect(afterDisable).toMatchObject({ state: 'disabled' })
    await controller.hubAction({ type: 'enable' })
    expect(lastSystemText()).toBe('enabled misc::echo')
    expect(composition.toolDisables.list(sid ?? '')).not.toContain('misc::echo')
  })

  it('protected 工具：d/e 只回执不执行', async () => {
    const { composition, controller } = await openPanelWithPlugin()
    composition.registry.register(
      {
        name: 'tool::load',
        inputSchema: { type: 'object' as const, properties: {} },
        source: 'builtin' as const,
      },
      async () => ({ content: [] }),
    )
    // 关闭再开以重新装配（注册在 open 之后）
    useChatStore.getState().closeHub()
    await controller.send('/tools')
    const idx = useChatStore
      .getState()
      .hubEntries.findIndex((e) => e.kind === 'tool' && e.name === 'tool::load')
    useChatStore.setState({ hubSelection: idx })
    await controller.hubAction({ type: 'disable' })
    expect(lastSystemText()).toBe('protected: tool::load')
    await controller.hubAction({ type: 'enable' })
    expect(lastSystemText()).toBe('protected: tool::load')
    const sid = (controller as unknown as { sessionId: string | null }).sessionId
    expect(composition.toolDisables.list(sid ?? '')).not.toContain('tool::load')
  })

  it('configure 提交：description=… 与 env.KEY=v（| 分割）→ hub.update + 回执', async () => {
    const { hub, controller, pluginId, pluginIdx } = await openPanelWithPlugin()
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'configure' })
    expect(useChatStore.getState().hubMode).toBe('configure')
    expect(useChatStore.getState().hubDraft).toBe('')
    useChatStore.getState().hubSetDraft('description=hello world | env.K=V')
    await controller.hubAction({ type: 'submit' })
    expect(lastSystemText()).toBe('configured demo')
    const entry = hub.get(pluginId)
    expect(entry?.description).toBe('hello world')
    expect((entry?.config as McpHubConfig).env?.['K']).toBe('V')
    expect(useChatStore.getState().hubMode).toBe('browse')
  })

  it('configure 非法草稿：错误回执且不退出表单', async () => {
    const { hub, controller, pluginIdx } = await openPanelWithPlugin()
    useChatStore.setState({ hubSelection: pluginIdx })
    await controller.hubAction({ type: 'configure' })
    useChatStore.getState().hubSetDraft('command=rm -rf /')
    await controller.hubAction({ type: 'submit' })
    expect(lastSystemText()).toContain('configure failed')
    expect(useChatStore.getState().hubMode).toBe('configure')
    expect(hub.list().some((e) => e.name === 'demo')).toBe(true)
  })

  it('import 提交：.mcp.json 粘贴导入 + 回执计数', async () => {
    const { hub, controller } = await openPanelWithPlugin()
    await controller.hubAction({ type: 'import' })
    expect(useChatStore.getState().hubMode).toBe('import')
    useChatStore
      .getState()
      .hubSetDraft(
        JSON.stringify({ mcpServers: { imported: { command: 'npx', args: ['-y', 'demo-mcp'] } } }),
      )
    await controller.hubAction({ type: 'submit' })
    expect(lastSystemText()).toContain('imported 1 plugin')
    expect(hub.list().some((e) => e.name === 'imported')).toBe(true)
    expect(useChatStore.getState().hubMode).toBe('browse')
  })

  it('close/expand/cancel 不触碰 hub（无回执）', async () => {
    const { controller } = await openPanelWithPlugin()
    const before = useChatStore.getState().hubEntries.length
    await controller.hubAction({ type: 'close' })
    expect(useChatStore.getState().hubOpen).toBe(false)
    await controller.hubAction({ type: 'expand' })
    await controller.hubAction({ type: 'cancel' })
    expect(useChatStore.getState().hubEntries.length).toBe(before)
  })
})

describe('中断', () => {
  it('interrupt 触发 abort；shutdown 对 busy run 先中断', async () => {
    const composition = makeComposition(async (params, emit) => {
      emit({ type: 'token', text: 'x', requestId: 'r' })
      await new Promise<void>((resolve) => {
        params.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      emit({ type: 'interrupted', requestId: 'r' })
    })
    const controller = new RunController(composition, makeConfig(freshDir()))
    const runPromise = controller.send('慢任务')
    for (let i = 0; i < 50 && !useChatStore.getState().busy; i += 1) {
      await new Promise((r) => setImmediate(r))
    }
    controller.shutdown()
    await runPromise
    expect(useChatStore.getState().busy).toBe(false)
    const kinds = useChatStore.getState().finalized.map((b) => b.kind)
    expect(kinds).toContain('system') // 「已中断」
  })
})
