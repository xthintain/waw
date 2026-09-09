// RunController 测试：FakeRunner 驱动 —— 命令分流 / run 启动 / busy 入队 /
// 中断 / HITL 桥 / persist 落盘 / bootstrap 恢复最近会话。
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStreamEvent, PendingHitl } from '@waw/shared-types'
import type { AgentComposition } from '../src/agent/composition.js'
import type { RunParams } from '../src/agent/runner.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { SessionToolDisableStore } from '../src/agent/tools/session-tool-disables.js'
import { registerEchoTool } from '../src/agent/tools/echo.tool.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'
import { PluginHubService } from '../src/agent/plugin-hub/plugin-hub.js'
import { PluginHubStore } from '../src/agent/plugin-hub/plugin-hub-store.js'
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
    const scriptPromise = this.script(params, this.emit).then(() => {
      done = true
      this.wake?.()
      this.wake = null
    })
    for (;;) {
      while (this.queue.length > 0) yield this.queue.shift()!
      if (done) break
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
    }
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

  it('/tools 列出注册工具', async () => {
    const controller = new RunController(
      makeComposition(() => Promise.resolve()),
      makeConfig(freshDir()),
    )
    await controller.send('/tools')
    expect(lastSystemText()).toContain('misc::echo')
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
