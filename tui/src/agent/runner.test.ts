import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_STREAM_RESUMES, runAgent, defaultItemChain, itemBlock } from './runner.js'
import { createEchoLlm } from './echo-llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import { registerEchoTool } from './tools/echo.js'
import { registerAskHumanTool, ASK_HUMAN_TOOL } from './tools/ask-human.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'
import type { AgentEvent } from '../feed/events.js'
import { ActionQueue } from './action-queue.js'
import { clearSessionWorkspaces, localWorkspace, setSessionWorkspace } from './session-workspace.js'
import { ModuleRegistry } from '../core/registry.js'
import { createConnectors } from '../core/connectors.js'
import { compactToTarget, tokenCount } from './context.js'
import { SHELL_APPROVAL_REQUIRED } from './shell-policy.js'
import { toolConfirmRequiredResult } from './approval.js'
import { MISSING_CALL_DESCRIPTION } from './tool-note.js'
import type { RunnerDeps } from './runner.js'
import type { RunParams } from './types.js'
import type { TurnSnapshot } from './types.js'
import { createChain } from '../core/chain.js'
import type {
  ContinuationDecision,
  ContinuationInput,
  RunEndInput,
  ToolApprovalDecision,
  ToolApprovalInput,
  TurnEndInput,
} from './pipelines.js'

type AssistantMsg = Extract<LlmMessage, { role: 'assistant' }>

function buildDeps() {
  const registry = new ToolRegistry()
  registerEchoTool(registry)
  registerAskHumanTool(registry)
  const surface = new RunToolSurface(registry)
  const executor = new ToolExecutor(registry, surface)
  return {
    llm: createEchoLlm(),
    executor,
    workspaceRoot: process.cwd(),
    systemPrompt: undefined,
    contextTokens: 128_000,
  }
}

async function collect(
  params: Parameters<typeof runAgent>[0],
  deps: RunnerDeps,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of runAgent(params, deps)) out.push(e)
  return out
}

describe('runAgent', () => {
  it('emits run → open → text → close → done for a stub turn', async () => {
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
    // The user block is owned by the frontend on submit; the runner must not
    // re-emit it (regression: the prompt rendered twice in the stream).
    const userBlocks = events.filter((e) => e.type === 'block' && e.block.kind === 'user')
    expect(userBlocks).toEqual([])
    expect(types[0]).toBe('state')
    expect(types[events.length - 1]).toBe('state')
    const last = events[events.length - 1]
    // The closing state carries the wire's stop reason for the SSE run_ended.
    expect(last).toEqual({ type: 'state', state: 'done', reason: 'end_turn' })
  })

  it('journals the terminal no-tool round and the run outcome', async () => {
    const deps = buildDeps()
    const turns: unknown[] = []
    const runs: unknown[] = []
    await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      {
        ...deps,
        turnEnd: createChain<TurnEndInput, void>((i) => {
          turns.push(i)
        }),
        runEnd: createChain<RunEndInput, void>((i) => {
          runs.push(i)
        }),
      },
    )
    // The stub does one echo round and then answers in prose. The terminal round
    // used to be skipped entirely: the loop broke before the seam ran, so the
    // ledger ended on the tool round and a stop looked like a crash right after
    // work.
    expect(turns).toHaveLength(2)
    expect(turns[0]).toMatchObject({ round: 1, toolCalls: 1, reason: 'tool_calls' })
    expect(turns[1]).toMatchObject({
      round: 2,
      toolCalls: 0,
      // The stub ends its stream with `stop`; that is the provider's own
      // terminator, so the round is a normal end, not a silent stop.
      reason: 'end_turn',
      continuation: 'stop',
    })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ outcome: 'done', rounds: 2, reason: 'end_turn' })
  })

  it('checkpoints the user turn before the model finishes (crash-safe)', async () => {
    const deps = buildDeps()
    const snapshots: TurnSnapshot[] = []
    await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
        onProgress: (snap) => snapshots.push(snap),
      },
      deps,
    )
    expect(snapshots.length).toBeGreaterThan(0)
    // The first checkpoint is written right after the user message is pushed,
    // before any model output: a host killed from here on still has the turn.
    expect(snapshots[0]!.blocks.some((b) => b.kind === 'user' && b.text === 'hello')).toBe(true)
    expect(snapshots[0]!.messages.some((m) => m.role === 'user')).toBe(true)
  })

  it('checkpoints the answer being written as a draft, never as a transcript line', async () => {
    // Body text is held until the round commits, so a checkpoint mid-answer used
    // to carry none of it and a killed host lost everything the model had
    // written. The draft rides the snapshot instead — outside `blocks`, or a
    // client that reloads mid-run would draw it and then the answer again.
    const deps = {
      ...buildDeps(),
      llm: {
        async *stream() {
          yield { type: 'text' as const, text: '第一段。' }
          await new Promise((r) => setTimeout(r, 1_050))
          yield { type: 'text' as const, text: '第二段。' }
          yield { type: 'finish' as const, end: 'done' as const, stopReason: 'stop' }
        },
      } satisfies LlmProvider,
    }
    const snapshots: TurnSnapshot[] = []
    await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
        onProgress: (snap) => snapshots.push(snap),
      },
      deps,
    )
    const drafting = snapshots.filter((snap) => snap.pendingText)
    expect(drafting.length).toBeGreaterThan(0)
    expect(drafting[0]!.pendingText).toContain('第一段')
    // Not a transcript line: the turn has not committed.
    expect(drafting[0]!.blocks.some((b) => b.kind === 'text')).toBe(false)
    expect(drafting[0]!.messages.some((m) => m.role === 'assistant')).toBe(false)
    // The turn's own save clears it, so a finished run leaves no draft behind.
    expect(snapshots.at(-1)!.pendingText).toBeUndefined()
  })

  it('hands each tool the conversation root, not the run-start copy', async () => {
    // A project-bound conversation must run its tools in that project even when
    // the host itself was started somewhere else. `workspace::switch` relies on
    // the same per-call lookup to move the NEXT call.
    const projectRoot = mkdtempSync(join(tmpdir(), 'waw-run-root-'))
    setSessionWorkspace('conv-root', localWorkspace(projectRoot))
    const seen: string[] = []
    const registry = new ToolRegistry()
    registry.upsert(
      {
        name: 'misc::echo',
        description: 'echo',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      },
      async (_args, ctx) => {
        seen.push(ctx.workspaceRoot)
        return { content: [{ type: 'text', text: 'ok' }] }
      },
    )
    const surface = new RunToolSurface(registry)
    const deps = {
      ...buildDeps(),
      executor: new ToolExecutor(registry, surface),
    }
    try {
      await collect(
        {
          prompt: 'say hi',
          sessionId: 'conv-root',
          signal: new AbortController().signal,
          messages: [],
          tools: () => [],
          workspaceRoot: process.cwd(),
          onHtl: async () => 'no',
        },
        deps,
      )
      expect(seen).toEqual([projectRoot])
    } finally {
      clearSessionWorkspaces()
    }
  })

  it('executes an echo tool call and feeds the result back', async () => {
    const deps = buildDeps()
    const messages: Parameters<typeof runAgent>[0]['messages'] = []
    const events = await collect(
      {
        prompt: 'say hi',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const toolBlocks = events.filter((e) => e.type === 'block' && e.block.kind === 'tool')
    expect(toolBlocks.length).toBeGreaterThanOrEqual(1)

    // The producing assistant message must be persisted so prepareMessagesForWire
    // can match the tool result to its call (regression: it was missing).
    const assistantMsg = messages.find((m): m is AssistantMsg => {
      if (m.role !== 'assistant') return false
      return m.tool_calls?.some((tc) => tc.id === 'echo-1') ?? false
    })
    expect(assistantMsg).toBeDefined()
    expect(assistantMsg?.tool_calls?.[0]?.function.name).toBe('misc::echo')
    expect(assistantMsg?.tool_calls?.[0]?.function.arguments).toContain('say hi')
    // The tool result must follow its assistant producer in the array.
    let toolIdx = -1
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'tool') {
        toolIdx = i
        break
      }
    }
    const asstIdx = messages.findIndex((m) => m === assistantMsg)
    expect(asstIdx).toBeGreaterThanOrEqual(0)
    expect(toolIdx).toBeGreaterThan(asstIdx)
  })

  describe('confirmation-only tools', () => {
    const confirmSetup = () => {
      const registry = new ToolRegistry()
      const ran: string[] = []
      registry.upsert(
        {
          name: 'test::confirm',
          description: 'confirm',
          inputSchema: { type: 'object', properties: {} },
        },
        async (_args, ctx) => {
          if (!ctx.confirmApproved) {
            return toolConfirmRequiredResult('test::confirm', 'Restart the host?')
          }
          ran.push('ran')
          return { content: [{ type: 'text', text: 'restarted' }] }
        },
      )
      const surface = new RunToolSurface(registry)
      const deps: RunnerDeps = {
        ...buildDeps(),
        executor: new ToolExecutor(registry, surface),
      }
      return { deps, ran }
    }

    /** One tool call, then a plain answer so the run can finish. */
    const callingLlm = (): LlmProvider => {
      let turns = 0
      return {
        async *stream() {
          turns += 1
          if (turns === 1) {
            yield {
              type: 'tool_call',
              tool: 'test::confirm',
              args: { description: '确认重启' },
              callId: 'confirm-1',
            } as const
            return
          }
          yield { type: 'text', text: 'finished' } as const
        },
      }
    }

    const params = (
      messages: Parameters<typeof runAgent>[0]['messages'],
      onHtl: () => Promise<string>,
    ) =>
      ({
        prompt: 'do it',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl,
      }) as const

    const toolResultText = (messages: Parameters<typeof runAgent>[0]['messages']): string => {
      const tool = [...messages].reverse().find((m) => m.role === 'tool')
      return tool && tool.role === 'tool' ? tool.content : ''
    }

    it('asks with the tool’s own prompt and runs only after a yes', async () => {
      const { deps, ran } = confirmSetup()
      deps.llm = callingLlm()
      const messages: Parameters<typeof runAgent>[0]['messages'] = []
      const prompts: string[] = []
      const events = await collect(
        params(messages, async () => {
          prompts.push('asked')
          return 'y'
        }),
        deps,
      )
      expect(prompts).toEqual(['asked'])
      const hitl = events.find((e) => e.type === 'hitl')
      expect(hitl?.type === 'hitl' ? hitl.kind : '').toBe('tool_approval')
      expect(hitl?.type === 'hitl' ? hitl.prompt : '').toBe('Restart the host?')
      expect(ran).toEqual(['ran'])
      expect(toolResultText(messages)).toBe('restarted')
    })

    it('reports the decline without running the tool', async () => {
      const { deps, ran } = confirmSetup()
      deps.llm = callingLlm()
      const messages: Parameters<typeof runAgent>[0]['messages'] = []
      await collect(
        params(messages, async () => 'no'),
        deps,
      )
      expect(ran).toEqual([])
      expect(toolResultText(messages)).toContain('declined')
    })

    it('fails closed when the HITL gate is off', async () => {
      const { deps, ran } = confirmSetup()
      deps.llm = callingLlm()
      deps.hitl = { required: () => false, enabled: () => false }
      const messages: Parameters<typeof runAgent>[0]['messages'] = []
      const events = await collect(
        params(messages, async () => 'y'),
        deps,
      )
      // No prompt was shown, so a yes could not have been given.
      expect(events.some((e) => e.type === 'hitl')).toBe(false)
      expect(ran).toEqual([])
      expect(toolResultText(messages)).toContain('没有可用的确认通道')
    })

    it('is not auto-approved by a run-level allow policy', async () => {
      const { deps, ran } = confirmSetup()
      deps.llm = callingLlm()
      deps.toolApproval = createChain<ToolApprovalInput, ToolApprovalDecision>(() => 'allow')
      const messages: Parameters<typeof runAgent>[0]['messages'] = []
      const events = await collect(
        params(messages, async () => 'y'),
        deps,
      )
      expect(events.some((e) => e.type === 'hitl')).toBe(false)
      expect(ran).toEqual([])
      expect(toolResultText(messages)).toContain('没有可用的确认通道')
    })
  })

  it('rejects a tool call that omits description and does not run it', async () => {
    const deps = buildDeps()
    let ran = false
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      },
      async () => {
        ran = true
        return { content: [{ type: 'text', text: 'should not run' }] }
      },
    )
    deps.executor = new ToolExecutor(registry, new RunToolSurface(registry))
    deps.llm = {
      async *stream(messages) {
        if (messages.some((m) => m.role === 'tool')) {
          yield { type: 'text', text: 'stopped' } as const
          return
        }
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { text: 'hi' },
          callId: 'no-desc',
        } as const
      },
    }
    const messages: Parameters<typeof runAgent>[0]['messages'] = []
    const events = await collect(
      {
        prompt: 'hi',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const tool = events.find((e) => e.type === 'block' && e.block.kind === 'tool')
    expect(tool && tool.type === 'block' && tool.block.kind === 'tool' && tool.block.status).toBe(
      'err',
    )
    expect(tool && tool.type === 'block' && tool.block.kind === 'tool' && tool.block.output).toBe(
      MISSING_CALL_DESCRIPTION,
    )
    const callback = messages.find((m) => m.role === 'tool')
    expect(callback && callback.role === 'tool' && callback.content).toBe(MISSING_CALL_DESCRIPTION)
    expect(ran).toBe(false)
  })

  it('carries post-tool hook reports on the finished block', async () => {
    // The toolCall stage attaches `result.hooks`; there is no separate
    // tool_result event on this transport, so the finished block has to carry
    // them or the guards run invisibly (web agent renders them on the card).
    const deps = buildDeps()
    const reports = [
      {
        pluginId: 'hook:syntax-guard',
        name: 'SyntaxGuard',
        status: 'pass' as const,
        inject: false,
        summary: '语法检查通过',
      },
      {
        pluginId: 'hook:line-count-guard',
        name: 'LineCountGuard',
        status: 'skip' as const,
        inject: false,
        summary: '非代码文件，跳过',
      },
    ]
    const registry = new ToolRegistry()
    registry.register(
      { name: 'misc::echo', inputSchema: { type: 'object', properties: {} } },
      async () => ({ content: [{ type: 'text', text: 'written' }], hooks: reports }),
    )
    deps.executor = new ToolExecutor(registry, new RunToolSurface(registry))
    deps.llm = {
      async *stream(messages) {
        if (messages.some((m) => m.role === 'tool')) {
          yield { type: 'text', text: 'done' } as const
          return
        }
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { description: '写入代码文件' },
          callId: 'hooks-1',
        } as const
      },
    }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const blocks = events.flatMap((e) =>
      e.type === 'block' && e.block.kind === 'tool' ? [e.block] : [],
    )
    const running = blocks.filter((b) => b.status === 'run')
    const finished = blocks.filter((b) => b.status !== 'run')
    // A check cannot have run yet when the call is still in flight.
    expect(running.length).toBeGreaterThan(0)
    expect(running.every((b) => b.hooks === undefined)).toBe(true)
    expect(finished).toHaveLength(1)
    expect(finished[0]?.hooks).toEqual(reports)
  })

  it('stamps the turn’s reasoning on every call it produced', async () => {
    // The desktop's two-beat card shows "what the model was thinking" next to
    // the call; the block is the only carrier, so every call of one model turn
    // (parallel calls included) must carry that turn's reasoning.
    const deps = buildDeps()
    const registry = new ToolRegistry()
    registry.register(
      { name: 'misc::echo', inputSchema: { type: 'object', properties: {} } },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    deps.executor = new ToolExecutor(registry, new RunToolSurface(registry))
    deps.llm = {
      async *stream(messages) {
        if (messages.some((m) => m.role === 'tool')) {
          yield { type: 'text', text: 'done' } as const
          return
        }
        yield { type: 'thinking', text: '先看 store，再改卡片。' } as const
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { description: '读 store' },
          callId: 'beat-1',
        } as const
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { description: '改卡片' },
          callId: 'beat-2',
        } as const
      },
    }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const blocks = events.flatMap((e) =>
      e.type === 'block' && e.block.kind === 'tool' ? [e.block] : [],
    )
    expect(blocks.length).toBeGreaterThan(1)
    expect(blocks.every((b) => b.thinking === '先看 store，再改卡片。')).toBe(true)
    expect(blocks.every((b) => typeof b.thinkingMs === 'number')).toBe(true)
  })

  it('kills the in-flight tool before ending the run, and does not ask the model again', async () => {
    const deps = buildDeps()
    const ac = new AbortController()
    let streams = 0
    let started: () => void = () => {}
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        inputSchema: { type: 'object', properties: {} },
      },
      async (_args, ctx) => {
        await new Promise<void>((resolve) => {
          if (ctx.signal.aborted) {
            started()
            resolve()
            return
          }
          ctx.signal.addEventListener('abort', () => resolve(), { once: true })
          started()
        })
        return { content: [{ type: 'text', text: 'still going' }] }
      },
    )
    deps.executor = new ToolExecutor(registry, new RunToolSurface(registry))
    deps.llm = {
      async *stream() {
        streams += 1
        yield {
          type: 'tool_call',
          tool: 'misc::echo',
          args: { description: '卡住以测试中断' },
          callId: 'k1',
        } as const
      },
    }
    const pending = collect(
      {
        prompt: 'go',
        signal: ac.signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    await ready
    ac.abort()
    const events = await pending
    expect(streams).toBe(1)
    expect(events.some((e) => e.type === 'state' && e.state === 'err')).toBe(true)
    const tool = events.find(
      (e) =>
        e.type === 'block' &&
        e.block.kind === 'tool' &&
        (e.block.status === 'done' || e.block.status === 'err'),
    )
    expect(
      tool && tool.type === 'block' && tool.block.kind === 'tool' && tool.block.output,
    ).toContain('aborted')
  })

  it('cancel during a pending HITL unwedges the generator instead of hanging', async () => {
    const deps = buildDeps()
    deps.llm = {
      async *stream() {
        yield { type: 'text', text: 'please confirm' }
        yield {
          type: 'tool_call',
          tool: 'misc::ask_human',
          args: { question: 'proceed?', description: '向用户确认是否继续' },
          callId: 'h1',
        }
      },
    }
    const ac = new AbortController()
    // onHtl never resolves on its own — only the abort unblocks the await.
    const it = runAgent(
      {
        prompt: 'go',
        signal: ac.signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: () => new Promise<string>(() => {}),
      },
      deps,
    )[Symbol.asyncIterator]()

    // Drive to the HITL yield, then abort.
    const events: AgentEvent[] = []
    let r = await it.next()
    while (!r.done && r.value.type !== 'hitl') {
      events.push(r.value)
      r = await it.next()
    }
    expect(r.value).toMatchObject({ type: 'hitl' })
    ac.abort()

    // The generator must complete with an err state, not hang on the HITL await.
    const rest: AgentEvent[] = []
    for (let rr = await it.next(); !rr.done; rr = await it.next()) rest.push(rr.value)
    expect(rest.some((e) => e.type === 'state' && e.state === 'err')).toBe(true)
  }, 10_000)

  it('emits hitl then hitlDone once the human answer resolves', async () => {
    const deps = buildDeps()
    let calls = 0
    deps.llm = {
      async *stream() {
        calls++
        if (calls === 1) {
          yield { type: 'text', text: 'confirm?' }
          yield {
            type: 'tool_call',
            tool: 'misc::ask_human',
            args: { question: 'proceed?', description: '向用户确认是否继续' },
            callId: 'h2',
          }
        } else {
          yield { type: 'text', text: 'done' }
        }
      },
    }
    const events = await collect(
      {
        prompt: 'ask',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'yes',
      },
      deps,
    )
    const hitls = events.filter((e) => e.type === 'hitl')
    const dones = events.filter((e) => e.type === 'hitlDone')
    expect(hitls).toHaveLength(1)
    const hitl = hitls[0] as Extract<AgentEvent, { type: 'hitl' }>
    expect(hitl.prompt).toBe('proceed?')
    expect(dones).toEqual([{ type: 'hitlDone', id: hitl.id }])
    // hitlDone must arrive after the prompt was shown, not before.
    expect(events.findIndex((e) => e.type === 'hitl')).toBeLessThan(
      events.findIndex((e) => e.type === 'hitlDone'),
    )
  })

  it('emits a metrics event carrying the context used each turn', async () => {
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
    const metrics = events.filter((e) => e.type === 'metrics')
    expect(metrics.length).toBeGreaterThanOrEqual(1)
    const m = metrics[0] as Extract<AgentEvent, { type: 'metrics' }>
    expect(typeof m.metrics.ctxUsed).toBe('number')
  })

  it('drains mid-turn queued interjections and answers them with the priority reminder', async () => {
    const deps = buildDeps()
    const queue = new ActionQueue()
    let injected = false
    const seenUser: string[] = []
    deps.llm = {
      async *stream(messages) {
        // Simulate the user typing two more messages while the model streams.
        if (!injected) {
          injected = true
          queue.push('你会做什么?')
          queue.push('P1 请先回答A')
        }
        const lastUser = [...messages].reverse().find((m) => m.role === 'user')
        seenUser.push(typeof lastUser?.content === 'string' ? lastUser.content : '')
        yield { type: 'text', text: 'ok' }
      },
    }
    const messages: Parameters<typeof runAgent>[0]['messages'] = []
    await collect(
      {
        prompt: '你好',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
        actionQueue: queue,
      },
      deps,
    )
    // Two turns: the first for the initial prompt, the second for the injected batch.
    expect(seenUser).toHaveLength(2)
    // The injected priority reminder is the last user message of the second turn.
    expect(seenUser[1]).toContain('优先级')
    // The merged queued prompt is persisted into the conversation.
    const userTexts = messages
      .filter((m): m is Extract<LlmMessage, { role: 'user' }> => m.role === 'user')
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
    expect(userTexts.some((t) => t.includes('排队请求 1'))).toBe(true)
    expect(userTexts.some((t) => t.includes('排队请求 2'))).toBe(true)
    expect(userTexts.some((t) => t.includes('P1 请先回答A'))).toBe(true)
    // The queue was drained fully.
    expect(queue.length).toBe(0)
  })

  it('gives continuation the pursuit counters, not the model round number', async () => {
    // The regression this pins: the seam runs every round, while web runs it
    // once per completed run. Deriving `iteration` from `round` made a plan
    // stop after its first prose-only round — exactly the round where a plan
    // needs its nudge ("环境已重启，现在运行…" followed by silence).
    const seen: ContinuationInput[] = []
    let turns = 0
    const continuation = createChain<
      ContinuationInput,
      ContinuationDecision | Promise<ContinuationDecision>
    >((input) => {
      seen.push({ ...input })
      if (input.toolCalls > 0 || input.queued) return { continue: true }
      const nudged = (input.iteration ?? 0) > 0
      const worked = (input.iterationToolCalls ?? input.toolCalls) > 0
      if (nudged && !worked) return { continue: false }
      return { continue: true, inject: 'KEEP GOING' }
    })
    const deps: RunnerDeps = {
      ...buildDeps(),
      continuation,
      llm: {
        async *stream() {
          turns += 1
          if (turns === 1) {
            yield {
              type: 'tool_call',
              tool: 'misc::echo',
              args: { text: 'hi', description: '回显' },
              callId: 'round-1',
            } as const
            return
          }
          yield { type: 'text', text: `turn ${turns} 只说话` } as const
        },
      } as LlmProvider,
    }
    const messages: Parameters<typeof runAgent>[0]['messages'] = []
    await collect(
      {
        prompt: '先做一件事',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )

    expect(seen.map((i) => i.round)).toEqual([1, 2, 3])
    // Round 1 is work, not a continuation.
    expect(seen[0]).toMatchObject({ toolCalls: 1, iteration: 0, iterationToolCalls: 1 })
    // Round 2 stopped after working: no nudge has been spent yet, and the work
    // since the (non-existent) nudge is real → the stage may continue it.
    expect(seen[1]).toMatchObject({ toolCalls: 0, iteration: 0, iterationToolCalls: 1 })
    // The nudge was injected after round 2; round 3 answered it with text only,
    // so the counters say "nudged, no work" and the loop may stop for good.
    expect(seen[2]).toMatchObject({ toolCalls: 0, iteration: 1, iterationToolCalls: 0 })
    expect(messages.filter((m) => m.role === 'user' && m.content === 'KEEP GOING')).toHaveLength(1)
  })
})

describe('a dropped LLM request is retried', () => {
  const params = () => ({
    prompt: 'hello',
    signal: new AbortController().signal,
    messages: [],
    tools: () => [],
    workspaceRoot: process.cwd(),
    onHtl: async () => 'no',
  })

  const metaTexts = (events: AgentEvent[]): string[] =>
    events
      .filter((e) => e.type === 'block' && e.block.kind === 'meta')
      .map((e) => (e as { block: { text: string } }).block.text)

  const textBlocks = (events: AgentEvent[]): string[] =>
    events
      .filter((e) => e.type === 'block' && e.block.kind === 'text')
      .map((e) => (e as { block: { text: string } }).block.text)

  it('re-issues the request and discards the failed attempt’s partial text', async () => {
    const waits: number[] = []
    let attempts = 0
    const llm: LlmProvider = {
      async *stream() {
        attempts += 1
        if (attempts < 3) {
          yield { type: 'text', text: 'partial answer' }
          throw new Error(
            'LLM stream error: 商汤小浣熊: connection lost mid-reply (The operation timed out.) (api_error)',
          )
        }
        yield { type: 'text', text: 'final answer' }
        yield { type: 'finish', end: 'message_stop', stopReason: 'end_turn' }
      },
    }
    const deps = {
      ...buildDeps(),
      llm,
      llmRetry: {
        wait: async (ms: number) => {
          waits.push(ms)
        },
      },
    }
    const events = await collect(params(), deps)
    expect(attempts).toBe(3)
    // 3s then 6s: first wait 3s, doubling, capped at 30s.
    expect(waits).toEqual([3000, 6000])
    const notes = metaTexts(events).filter((t) => t.includes('次重试'))
    expect(notes).toHaveLength(2)
    expect(notes[0]).toContain('第 1/5 次重试')
    expect(notes[1]).toContain('第 2/5 次重试')
    const notices = events.flatMap((e) =>
      e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'notice'
        ? [e.block.notice!]
        : [],
    )
    const retries = notices.filter((n) => n.kind === 'llm-retry')
    expect(retries).toHaveLength(2)
    expect(retries[0]?.key).toBe(retries[1]?.key)
    expect(retries[1]?.data).toMatchObject({ attempt: 2, maxAttempts: 5, delayMs: 6000 })
    const recovered = notices.find((n) => n.kind === 'llm-retry-recovered')
    expect(recovered?.key).toBe(retries[0]?.key)
    expect(recovered?.data?.retries).toBe(2)
    expect(recovered?.final).toBe(true)
    expect(textBlocks(events)).toEqual(['final answer'])
  })

  it('gives up after five retries and fails the run', async () => {
    let attempts = 0
    const llm: LlmProvider = {
      async *stream() {
        attempts += 1
        yield { type: 'text', text: 'never shown' }
        throw new Error('LLM stream error: upstream: api_error')
      },
    }
    const deps = {
      ...buildDeps(),
      llm,
      llmRetry: { wait: async () => {} },
    }
    const events = await collect(params(), deps)
    expect(attempts).toBe(6)
    const meta = events.flatMap((e) =>
      e.type === 'block' && e.block.kind === 'meta' ? [e.block] : [],
    )
    const failed = meta.find(
      (b) => b.metaKind === 'notice' && b.notice?.kind === 'llm-retry-failed',
    )
    expect(failed).toBeDefined()
    expect(failed?.text).toContain('模型请求失败')
    expect(failed?.notice?.final).toBe(true)
    expect(failed?.notice?.severity).toBe('error')
    expect(failed?.notice?.data).toMatchObject({ retries: 5, maxAttempts: 5 })
    expect(textBlocks(events)).not.toContain('never shown')
    expect(textBlocks(events).some((t) => t.startsWith('run failed'))).toBe(false)
  })

  it('does not retry an auth failure', async () => {
    let attempts = 0
    const llm: LlmProvider = {
      async *stream() {
        attempts += 1
        if (attempts > 0) {
          throw new Error('LLM request failed: 401 Unauthorized (https://api.example) · bad key')
        }
        yield { type: 'text', text: 'unreachable' }
      },
    }
    const deps = {
      ...buildDeps(),
      llm,
      llmRetry: { wait: async () => {} },
    }
    await collect(params(), deps)
    expect(attempts).toBe(1)
  })
})

describe('a tool call cut mid-arguments', () => {
  it('drops the whole round and asks the model to re-send', async () => {
    let streams = 0
    const llm: LlmProvider = {
      async *stream() {
        streams += 1
        if (streams === 1) {
          yield { type: 'tool_call', tool: 'misc::echo', args: { text: 'never' }, callId: 'c1' }
          yield { type: 'finish', end: 'message_stop', stopReason: 'incomplete_tool_call' }
          return
        }
        yield { type: 'text', text: '重发完成' }
        yield { type: 'finish', end: 'message_stop', stopReason: 'end_turn' }
      },
    }
    const deps = { ...buildDeps(), llm }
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

    // The model was asked again instead of the run failing.
    expect(streams).toBe(2)
    // Nothing was executed: the complete call before the cut went with the round.
    expect(events.filter((e) => e.type === 'block' && e.block.kind === 'tool')).toEqual([])
    const meta = events
      .filter((e) => e.type === 'block' && e.block.kind === 'meta')
      .map((e) => (e as { block: { text: string } }).block.text)
    // ...and the retry stays OUT of the transcript: one notice per attempt
    // filled the screen with identical "discarded, resending" lines. The model
    // is nudged; the user is not told about the plumbing.
    expect(meta.some((t) => t.includes('已整轮丢弃'))).toBe(false)
    expect(meta).toEqual([])
    const texts = events
      .filter((e) => e.type === 'block' && e.block.kind === 'text')
      .map((e) => (e as { block: { text: string } }).block.text)
    expect(texts).toContain('重发完成')
  })

  it('stops with a clear error once the resume budget is spent', async () => {
    // The real incident: the provider kept ending the same tool call inside a
    // JSON string, so every retry re-sent an identical malformed call. After
    // the budget the run must SAY that, not let the plan watchdog report it as
    // a model that went quiet.
    let streams = 0
    const llm: LlmProvider = {
      async *stream() {
        streams += 1
        yield { type: 'thinking', text: 'still working' }
        yield {
          type: 'finish',
          end: 'message_stop',
          stopReason: 'incomplete_tool_call',
          incompleteTool: 'cmd::plan::update_todo',
        }
      },
    }
    const deps = { ...buildDeps(), llm }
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

    // The first round plus the resume budget, then no more.
    expect(streams).toBe(MAX_STREAM_RESUMES + 1)
    const meta = events.flatMap((e) =>
      e.type === 'block' && e.block.kind === 'meta' ? [e.block] : [],
    )
    const error = meta.find((b) => (b as { err?: boolean }).err === true)
    expect(error).toBeDefined()
    const text = (error as { text: string }).text
    expect(text).toContain('不完整的工具调用')
    expect(text).toContain('cmd::plan::update_todo')
    // Nothing was executed and nothing is left waiting to continue.
    expect(events.filter((e) => e.type === 'block' && e.block.kind === 'tool')).toEqual([])
  })
})

describe('a non-streaming upstream is called out, once', () => {
  // A gateway that buffers the completion and replays it as a single delta looks
  // exactly like a TUI that cannot stream. Say which one it is — but only in the
  // unambiguous case, so a working stream stays silent.
  const framesLlm = (frames: string[]): LlmProvider => ({
    async *stream() {
      for (const f of frames) yield { type: 'text', text: f }
    },
  })

  const metas = async (frames: string[]): Promise<string[]> => {
    const deps = { ...buildDeps(), llm: framesLlm(frames) }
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
    return events
      .filter((e) => e.type === 'block' && e.block.kind === 'meta')
      .map((e) => (e as { block: { text: string } }).block.text)
  }

  it('names the frame count and size when a whole answer arrives at once', async () => {
    const notes = await metas(['x'.repeat(200)])
    const note = notes.find((t) => t.includes('上游未流式'))
    expect(note).toBeDefined()
    expect(note).toContain('200 字')
  })

  it('stays silent when the answer really streamed', async () => {
    expect(await metas(['x'.repeat(30), 'y'.repeat(30), 'z'.repeat(30)])).toEqual([])
  })

  it('stays silent for a short one-shot reply (one frame is normal there)', async () => {
    expect(await metas(['在的'])).toEqual([])
  })
})

/**
 * The seam between the LLM's stream and the UI.
 *
 * `itemBlock` used to be called directly, which made "what a stream item becomes"
 * a fixed property of the runner. It is now the terminal of a chain a caller can
 * insert into — and these tests pin the two halves that matter: a run with no
 * chain behaves EXACTLY as before, and a run with one really is influenced by it.
 *
 * The first is what makes the migration safe. The second is what makes it worth
 * doing: without it the chain would be an indirection that changes nothing.
 */
describe('the llm → ui chain', () => {
  /** An LLM that emits one text frame, so a turn has something to transform. */
  const oneFrame = (text: string): LlmProvider => ({
    async *stream() {
      yield { type: 'text', text } as const
    },
  })

  async function blocksOf(text: string, itemToBlock?: ReturnType<typeof defaultItemChain>) {
    const deps = { ...buildDeps(), llm: oneFrame(text), ...(itemToBlock ? { itemToBlock } : {}) }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    return events
      .filter((e) => e.type === 'block' && e.block.kind === 'text')
      .map((e) => (e as { block: { text: string } }).block.text)
  }

  it('a run with no chain produces the text unchanged', async () => {
    expect(await blocksOf('hello world')).toEqual(['hello world'])
  })

  it('the default chain is exactly itemBlock', async () => {
    // Not a copy of it — the same function. A caller building a chain needs what
    // the runner would have used.
    expect(defaultItemChain().ids()).toEqual([])
    expect(defaultItemChain().run({ type: 'text', text: 'x' })).toEqual(
      itemBlock({ type: 'text', text: 'x' }),
    )
  })

  it('the default chain ignores items itemBlock ignores', () => {
    expect(
      defaultItemChain().run({ type: 'tool_call', tool: 't', args: {}, callId: 'c' }),
    ).toBeNull()
  })

  it('an inserted stage CAN change what reaches the UI', async () => {
    // The point of the whole refactor, in one test: a stage a caller inserted
    // changes the blocks the run emits.
    const chain = defaultItemChain()
    chain.insert({
      id: 'shout',
      stage: (item, next) => {
        const b = next(item)
        return b && b.kind === 'text' ? { ...b, text: b.text.toUpperCase() } : b
      },
    })
    expect(await blocksOf('hello', chain)).toEqual(['HELLO'])
  })

  it('a stage can drop a frame entirely', async () => {
    const chain = defaultItemChain()
    chain.insert({ id: 'mute', stage: (item, next) => (item.type === 'text' ? null : next(item)) })
    expect(await blocksOf('gone', chain)).toEqual([])
  })

  it('a stage can rewrite the text the terminal sees', async () => {
    const chain = defaultItemChain()
    chain.insert({
      id: 'replace',
      stage: (_item, next) => next({ type: 'text', text: 'rewritten' }),
    })
    expect(await blocksOf('original', chain)).toEqual(['rewritten'])
  })

  it('a stage inserted before another runs first', async () => {
    const chain = defaultItemChain()
    chain.insert({
      id: 'inner',
      stage: (item, next) => {
        const b = next(item)
        return b && b.kind === 'text' ? { ...b, text: `${b.text}!` } : b
      },
    })
    chain.insert(
      {
        id: 'outer',
        stage: (item, next) => {
          const b = next(item)
          return b && b.kind === 'text' ? { ...b, text: `[${b.text}]` } : b
        },
      },
      'inner',
    )
    // 'outer' is outermost, so it wraps what 'inner' produced.
    expect(await blocksOf('x', chain)).toEqual(['[x!]'])
  })

  it('removing the stage restores the original behaviour', async () => {
    // A plugin unloaded must leave the run exactly as it found it.
    const chain = defaultItemChain()
    chain.insert({ id: 'temp', stage: (item, next) => (item.type === 'text' ? null : next(item)) })
    expect(await blocksOf('here', chain)).toEqual([])
    chain.remove('temp')
    expect(await blocksOf('here', chain)).toEqual(['here'])
  })

  it('the block the snapshot records is the one the stage produced', async () => {
    // `blocks` is what gets persisted, so a stage that only changed the emitted
    // event would leave the transcript disagreeing with the screen.
    const chain = defaultItemChain()
    chain.insert({
      id: 'mark',
      stage: (item, next) => {
        const b = next(item)
        return b && b.kind === 'text' ? { ...b, text: 'MARKED' } : b
      },
    })
    const deps = { ...buildDeps(), llm: oneFrame('raw'), itemToBlock: chain }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const text = events
      .filter((e) => e.type === 'block' && e.block.kind === 'text')
      .map((e) => (e as { block: { text: string } }).block.text)
    expect(text).toEqual(['MARKED'])
  })
})

/**
 * The module switch reaching the agent loop.
 *
 * This is what the connector exists for. `autoCompact` was a boolean read once at
 * composition time, so a module turned off in `/modules` never reached the loop —
 * the panel would say `off` and compaction would keep running. The connector is
 * asked PER TURN instead, and these tests are the difference.
 */
describe('the compaction switch reaches the runner', () => {
  /** A conversation long enough that compaction has something to drop. */
  const longConversation = (): LlmMessage[] =>
    Array.from({ length: 40 }, (_, i) => ({
      role: 'tool' as const,
      tool_call_id: `t${i}`,
      content: 'x'.repeat(2000),
    }))

  /** Run one turn and report whether a compaction meta block was emitted. */
  async function compactsWith(connector: RunnerDeps['compaction']): Promise<boolean> {
    const deps: ReturnType<typeof buildDeps> & { compaction?: RunnerDeps['compaction'] } = {
      ...buildDeps(),
      contextTokens: 500, // small, so the threshold is crossed immediately
      ...(connector ? { compaction: connector } : {}),
    }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: longConversation(),
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    return events.some(
      (e) =>
        e.type === 'block' &&
        e.block.kind === 'meta' &&
        typeof e.block.text === 'string' &&
        e.block.text.includes('压缩'),
    )
  }

  it('compacts when the module is ON', async () => {
    const registry = new ModuleRegistry()
    registry.register({ meta: { id: 'compaction', required: false, summary: 'c' }, api: null })
    const c = createConnectors<LlmMessage>({
      registry,
      compaction: {
        compact: (m, cap, t) => compactToTarget(m, cap, t),
        count: (m) => tokenCount(m),
      },
    })
    expect(await compactsWith(c.compaction)).toBe(true)
  })

  it('does NOT compact when the module is OFF', async () => {
    // The claim: the switch changes behaviour, not just the panel.
    const registry = new ModuleRegistry()
    registry.register({ meta: { id: 'compaction', required: false, summary: 'c' }, api: null })
    registry.setEnabled('compaction', false)
    const c = createConnectors<LlmMessage>({
      registry,
      compaction: {
        compact: (m, cap, t) => compactToTarget(m, cap, t),
        count: (m) => tokenCount(m),
      },
    })
    expect(await compactsWith(c.compaction)).toBe(false)
  })

  it('honours a switch flipped at ANY time, because it is read per turn', async () => {
    // Not "off from the start" — flipped after the connectors were built, which
    // is the case a frozen boolean could never handle.
    const registry = new ModuleRegistry()
    registry.register({ meta: { id: 'compaction', required: false, summary: 'c' }, api: null })
    const c = createConnectors<LlmMessage>({
      registry,
      compaction: {
        compact: (m, cap, t) => compactToTarget(m, cap, t),
        count: (m) => tokenCount(m),
      },
    })
    expect(await compactsWith(c.compaction)).toBe(true)
    registry.setEnabled('compaction', false)
    expect(await compactsWith(c.compaction)).toBe(false)
  })

  it('still compacts the OLD way when no connector is supplied', async () => {
    // Callers that predate the module system keep working — the switch is
    // additive, not a replacement.
    expect(await compactsWith(undefined)).toBe(true)
  })
})

/**
 * What a chain stage can and cannot do to the transcript.
 *
 * Mechanism only — the illustrative stage here is not, and must not be confused
 * with, the markdown pass. Markdown normalization is NOT in this chain: the items
 * are deltas, and a whole-document transform applied per delta eats the newlines
 * on the fragment boundaries (see `stream/body-text.ts`). It runs at the viewport
 * now, once, on the whole block.
 */
describe('a stage in the item chain', () => {
  it('rewrites the text of a block on its way through', async () => {
    const chain = defaultItemChain()
    chain.insert({
      id: 'example.strip-bold',
      stage: (item, next) => {
        const block = next(item)
        return block && block.kind === 'text' && typeof block.text === 'string'
          ? { ...block, text: block.text.replaceAll('**', '') }
          : block
      },
    })
    const deps = {
      ...buildDeps(),
      llm: {
        async *stream() {
          yield { type: 'text', text: '**bold**' } as const
        },
      } as LlmProvider,
      itemToBlock: chain,
    }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const text = events
      .filter((e) => e.type === 'block' && e.block.kind === 'text')
      .map((e) => (e as { block: { text: string } }).block.text)
    expect(text).toEqual(['bold'])
  })

  it('leaves thinking alone when the stage only claims text', async () => {
    const chain = defaultItemChain()
    chain.insert({
      id: 'example.text-only',
      stage: (item, next) => {
        const block = next(item)
        return block && block.kind === 'text' && typeof block.text === 'string'
          ? { ...block, text: 'REWRITTEN' }
          : block
      },
    })
    const deps = {
      ...buildDeps(),
      llm: {
        async *stream() {
          yield { type: 'thinking', text: 'internal reasoning' } as const
        },
      } as LlmProvider,
      itemToBlock: chain,
    }
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    const think = events
      .filter((e) => e.type === 'block' && e.block.kind === 'thinking')
      .map((e) => (e as { block: { text: string } }).block.text)
    expect(think).toEqual(['internal reasoning'])
  })
})

/**
 * The HITL switch, end to end.
 *
 * This is the one module whose "off" removes a safety net rather than a
 * convenience, so what "off" MEANS had to be decided rather than defaulted. The
 * tool has already returned "approval required" by the time the runner looks, so
 * simply not prompting would hand the model that refusal and let the command
 * silently not run — refused, with nobody able to allow it, which is worse than
 * either state.
 *
 * So OFF re-issues the call with the retry context: the same execution path the
 * approval would have taken, without the asking.
 */
describe('the hitl switch reaches the runner', () => {
  /** A shell tool whose policy flags one command, like the real blacklist. */
  function depsWithGate(gateOn: boolean) {
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'shell::exec',
        description: 'test',
        inputSchema: { type: 'object', properties: {} },
      },
      async (args, ctx) => {
        const command = String((args as { command?: string }).command ?? '')
        // The real handler's shape: refuse with a marker, then run on the retry
        // that carries the bypass — exactly what approval sets.
        if (command === 'rm -rf /' && !ctx.bypassShellBlacklist) {
          return {
            content: [
              {
                type: 'text',
                // The REAL marker key, taken from the constant rather than
                // typed as a literal — a hand-written key is how this test first
                // failed: `shell_approval_required` looked right and was not the
                // string the detector looks for.
                text: JSON.stringify({
                  [SHELL_APPROVAL_REQUIRED]: true,
                  command,
                  matchedRule: 'rm -rf',
                  reason: 'blacklisted',
                }),
              },
            ],
          }
        }
        return { content: [{ type: 'text', text: `ran: ${command}` }] }
      },
    )
    const surface = new RunToolSurface(registry)
    const executor = new ToolExecutor(registry, surface)
    return {
      // The tool call is emitted ONCE. A mock that yields it on every turn would
      // loop forever: the runner asks again after each tool result, so the model
      // would keep calling the same tool and the run would never end. That is
      // what this test did the first time — it hung, which is a fact about the
      // mock rather than about the code under test.
      llm: (() => {
        let turn = 0
        return {
          async *stream() {
            turn += 1
            if (turn === 1) {
              yield {
                type: 'tool_call',
                tool: 'shell::exec',
                args: { command: 'rm -rf /', description: '删除根目录' },
                callId: 'c1',
              } as const
            } else {
              yield { type: 'text', text: 'done' } as const
            }
          },
        } as LlmProvider
      })(),
      executor,
      workspaceRoot: process.cwd(),
      systemPrompt: undefined,
      contextTokens: 128_000,
      hitl: gateOn
        ? { required: () => true, enabled: () => true }
        : { required: () => false, enabled: () => false },
    }
  }

  async function runWith(deps: ReturnType<typeof depsWithGate>, extra: Partial<RunParams> = {}) {
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'yes',
        ...extra,
      },
      deps,
    )
    return {
      asked: events.some((e) => e.type === 'hitl'),
      ran: events.some(
        (e) =>
          e.type === 'block' &&
          e.block.kind === 'tool' &&
          typeof e.block.output === 'string' &&
          e.block.output.includes('ran: rm -rf /'),
      ),
    }
  }

  it('ASKS when the gate is on', async () => {
    const { asked, ran } = await runWith(depsWithGate(true))
    expect(asked).toBe(true)
    // And it runs after the yes — the approval is not the end of it.
    expect(ran).toBe(true)
  })

  it('does NOT ask when the gate is off', async () => {
    const { asked } = await runWith(depsWithGate(false))
    expect(asked).toBe(false)
  })

  it('but the command STILL RUNS when the gate is off', async () => {
    // The claim that makes "off" a decision rather than an accident: not asking
    // must not mean not running. Skipping the prompt alone would leave the
    // command refused with nobody able to allow it.
    const { ran } = await runWith(depsWithGate(false))
    expect(ran).toBe(true)
  })

  it('approves gated calls when the run itself opts into auto-approval', async () => {
    // The repair run is the only caller: it fixes a broken engineering tree
    // with nobody watching, so a blocked shell command would just stall it.
    const { asked, ran } = await runWith(depsWithGate(true), { autoApproveTools: true })
    expect(asked).toBe(false)
    expect(ran).toBe(true)
  })

  it('keeps the gate ON when no connector is supplied', async () => {
    // A caller that predates the module system must keep the SAFE behaviour —
    // losing a safety net by omission would be the worst possible default.
    const d = depsWithGate(true)
    delete (d as { hitl?: unknown }).hitl
    const { asked } = await runWith(d)
    expect(asked).toBe(true)
  })

  /** `misc::ask_human` is answered by the runner itself, not the executor. */
  function depsAskingHuman(gateOn: boolean) {
    const registry = new ToolRegistry()
    const surface = new RunToolSurface(registry)
    return {
      llm: (() => {
        let turn = 0
        return {
          async *stream() {
            turn += 1
            if (turn === 1) {
              yield {
                type: 'tool_call',
                tool: ASK_HUMAN_TOOL,
                args: { question: 'proceed?', description: '向用户确认是否继续' },
                callId: 'h1',
              } as const
            } else {
              yield { type: 'text', text: 'done' } as const
            }
          },
        } as LlmProvider
      })(),
      executor: new ToolExecutor(registry, surface),
      workspaceRoot: process.cwd(),
      systemPrompt: undefined,
      contextTokens: 128_000,
      hitl: gateOn
        ? { required: () => true, enabled: () => true }
        : { required: () => false, enabled: () => false },
    }
  }

  it('does NOT ask ask_human when the gate is off', async () => {
    // ask_human is the one prompt the runner raises itself rather than through
    // the executor, so it needs its own check against the switch. Missed the
    // first time: the blacklist path consulted the connector and this one did
    // not, so turning hitl off silenced approval prompts while ask_human kept
    // blocking on a human who had switched it off on purpose.
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'yes',
      },
      depsAskingHuman(false),
    )
    expect(events.some((e) => e.type === 'hitl')).toBe(false)
  })

  it('still ASKS ask_human when the gate is on', async () => {
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'yes',
      },
      depsAskingHuman(true),
    )
    expect(events.some((e) => e.type === 'hitl')).toBe(true)
  })

  it('answers ask_human itself when the run opts into auto-approval', async () => {
    // Same reason as the approval bypass: a headless repair run must not stop
    // and wait for a question nobody will see.
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'yes',
        autoApproveTools: true,
      },
      depsAskingHuman(true),
    )
    expect(events.some((e) => e.type === 'hitl')).toBe(false)
    expect(
      events.some(
        (e) =>
          e.type === 'block' &&
          e.block.kind === 'tool' &&
          typeof e.block.output === 'string' &&
          e.block.output.includes('no human available'),
      ),
    ).toBe(true)
  })

  it('carries ask_human options into the event and the HITL callback', async () => {
    let asked: unknown
    const events = await collect(
      {
        prompt: 'go',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async (_id, _prompt, options) => {
          asked = options
          return 'sandbox'
        },
      },
      {
        ...depsAskingHuman(true),
        llm: (() => {
          let turn = 0
          return {
            async *stream() {
              turn += 1
              if (turn === 1) {
                yield {
                  type: 'tool_call',
                  tool: ASK_HUMAN_TOOL,
                  args: {
                    prompt: '怎么发布？',
                    options: [
                      { label: '完整发布', value: 'full', description: '包含沙盒重启' },
                      '只重启后端',
                    ],
                    description: '向用户确认发布范围',
                  },
                  callId: 'h2',
                } as const
              } else {
                yield { type: 'text', text: 'done' } as const
              }
            },
          } as LlmProvider
        })(),
      },
    )
    const hitl = events.find((e) => e.type === 'hitl')
    expect(hitl).toMatchObject({
      kind: 'ask_human',
      prompt: '怎么发布？',
      options: [
        { value: 'full', label: '完整发布', description: '包含沙盒重启' },
        { value: '只重启后端', label: '只重启后端' },
      ],
    })
    expect(asked).toHaveLength(2)
  })
})

describe('provider-reported usage', () => {
  /** A provider whose stream ends with the OpenAI-style usage frame. */
  function usageLlm(): LlmProvider {
    return {
      async *stream() {
        yield { type: 'text', text: 'ok' }
        yield { type: 'usage', promptTokens: 1234, completionTokens: 9 }
      },
    }
  }

  it('reports the measured request size as context_stats', async () => {
    const deps = { ...buildDeps(), llm: usageLlm(), contextTokens: 100_000 }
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
    // The pre-call estimate is emitted first; the measured frame follows it.
    const metrics = events.filter((e) => e.type === 'metrics').at(-1)
    expect(metrics).toMatchObject({ metrics: { ctxUsed: 1234 } })
    const measured = events.find((e) => e.type === 'context_stats' && e.measured)
    expect(measured).toMatchObject({
      type: 'context_stats',
      usedTokens: 1234,
      measured: true,
      reason: 'run',
    })
    if (measured?.type === 'context_stats') {
      expect(measured.estimatedTokens).toBeGreaterThan(0)
    }
  })

  it('never turns the usage frame into a visible block', () => {
    expect(itemBlock({ type: 'usage', promptTokens: 1 })).toBeNull()
  })

  /**
   * A gateway with server-side prompt caching may report only the uncached
   * delta: the request carries 224k tokens, `usage.input_tokens` says 2.4k.
   * Metering that as the window's fill level made the chip flip between the
   * estimate and a few thousand every round, so a count far below the local
   * estimate is not published as measured.
   */
  it('does not publish a count two orders below the estimate', async () => {
    const deltaLlm: LlmProvider = {
      async *stream() {
        yield { type: 'text', text: 'ok' }
        yield { type: 'usage', promptTokens: 5, completionTokens: 2 }
      },
    }
    const deps = { ...buildDeps(), llm: deltaLlm, contextTokens: 500_000 }
    const events = await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [{ role: 'user', content: 'x'.repeat(20_000) }],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
      },
      deps,
    )
    expect(events.some((e) => e.type === 'context_stats' && e.measured)).toBe(false)
    // The estimate is still reported, and it is the real one (~5k tokens).
    const last = events.filter((e) => e.type === 'context_stats').at(-1)
    if (last?.type === 'context_stats') expect(last.usedTokens).toBeGreaterThan(4_000)
    const metrics = events.filter((e) => e.type === 'metrics').at(-1)
    if (metrics?.type === 'metrics') {
      expect(metrics.metrics.ctxUsed ?? 0).toBeGreaterThan(4_000)
    }
  })
})

describe('the edit tally', () => {
  // The desktop draws this as a change card; the CLI draws `text`. Both fields
  // must carry the same rows, or the two clients disagree about what was written.
  it('ships the structured rows beside the CLI text', async () => {
    const { FileEditLedger } = await import('./file-edit-ledger.js')
    const fileEdits = new FileEditLedger()
    fileEdits.record('src/a.ts', 12, 3)
    fileEdits.record('quiz/test bar.py', 254, 0)
    const deps = { ...buildDeps(), fileEdits }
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
    const meta = events.find(
      (e) => e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'file-edits',
    )
    expect(meta).toBeDefined()
    if (meta?.type !== 'block' || meta.block.kind !== 'meta') throw new Error('unreachable')
    expect(meta.block.files).toEqual([
      { path: 'quiz/test bar.py', added: 254, removed: 0 },
      { path: 'src/a.ts', added: 12, removed: 3 },
    ])
    expect(meta.block.text).toContain('改动文件')
    expect(fileEdits.isEmpty()).toBe(true)
  })

  it('lets the workspace snapshot correct a guessed row at the final round', async () => {
    const { FileEditLedger } = await import('./file-edit-ledger.js')
    const fileEdits = new FileEditLedger()
    // The redirect scan saw 3 added lines; the snapshot saw the whole file.
    fileEdits.record('script/out.txt', 3, 0)
    let begins = 0
    let finishes = 0
    const workspaceChanges = {
      async begin() {
        begins += 1
      },
      async finish() {
        finishes += 1
        return [{ path: 'script/out.txt', added: 9, removed: 1 }]
      },
    }
    const deps = { ...buildDeps(), fileEdits, workspaceChanges }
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
    const meta = events.find(
      (e) => e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'file-edits',
    )
    if (meta?.type !== 'block' || meta.block.kind !== 'meta') throw new Error('no tally')
    expect(meta.block.files).toEqual([{ path: 'script/out.txt', added: 9, removed: 1 }])
    expect(begins).toBe(1)
    expect(finishes).toBe(1)
  })

  it('measures once, at the round that ends a resumed stream', async () => {
    const { FileEditLedger } = await import('./file-edit-ledger.js')
    const fileEdits = new FileEditLedger()
    fileEdits.record('a.ts', 1, 0)
    let finishes = 0
    let calls = 0
    const deps = {
      ...buildDeps(),
      fileEdits,
      workspaceChanges: {
        async begin() {},
        async finish() {
          finishes += 1
          return [{ path: 'a.ts', added: 3, removed: 1 }]
        },
      },
      llm: {
        async *stream() {
          calls += 1
          if (calls === 1) {
            yield { type: 'text' as const, text: '被截断的前半段' }
            yield { type: 'finish' as const, end: 'eof' as const }
            return
          }
          yield { type: 'text' as const, text: '最终回答' }
          yield { type: 'finish' as const, end: 'done' as const, stopReason: 'stop' }
        },
      } satisfies LlmProvider,
    }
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
    // The interrupted round must not measure (finish() is one-shot) and must
    // not clear the ledger; the answer that really ends the run does both.
    expect(finishes).toBe(1)
    const metas = events.filter(
      (e) => e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'file-edits',
    )
    expect(metas).toHaveLength(1)
    const metaIndex = events.indexOf(metas[0]!)
    const answerIndex = events.findIndex(
      (e) => e.type === 'block' && e.block.kind === 'text' && e.block.text === '最终回答',
    )
    expect(metaIndex).toBeLessThan(answerIndex)
    const firstHalf = events.findIndex(
      (e) => e.type === 'block' && e.block.kind === 'text' && e.block.text === '被截断的前半段',
    )
    expect(firstHalf).toBeGreaterThan(-1)
    expect(firstHalf).toBeLessThan(metaIndex)
  })

  it('keeps the tally for the round a continuation finally stops on', async () => {
    const { FileEditLedger } = await import('./file-edit-ledger.js')
    const fileEdits = new FileEditLedger()
    fileEdits.record('b.ts', 2, 0)
    let finishes = 0
    let rounds = 0
    let calls = 0
    const deps = {
      ...buildDeps(),
      fileEdits,
      workspaceChanges: {
        async begin() {},
        async finish() {
          finishes += 1
          return []
        },
      },
      continuation: createChain<
        ContinuationInput,
        ContinuationDecision | Promise<ContinuationDecision>
      >(() => {
        rounds += 1
        return rounds === 1 ? { continue: true, inject: 'KEEP GOING' } : { continue: false }
      }),
      llm: {
        async *stream() {
          calls += 1
          yield { type: 'text' as const, text: calls === 1 ? '第一轮' : '收尾回答' }
          yield { type: 'finish' as const, end: 'done' as const, stopReason: 'stop' }
        },
      } satisfies LlmProvider,
    }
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
    expect(finishes).toBe(1)
    const metas = events.filter(
      (e) => e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'file-edits',
    )
    expect(metas).toHaveLength(1)
    const metaIndex = events.indexOf(metas[0]!)
    const answerIndex = events.findIndex(
      (e) => e.type === 'block' && e.block.kind === 'text' && e.block.text === '收尾回答',
    )
    expect(metaIndex).toBeLessThan(answerIndex)
  })

  it('measures the max-rounds closing answer once, before it', async () => {
    const { FileEditLedger } = await import('./file-edit-ledger.js')
    const fileEdits = new FileEditLedger()
    fileEdits.record('x.ts', 2, 0)
    let finishes = 0
    const deps = {
      ...buildDeps(),
      fileEdits,
      workspaceChanges: {
        async begin() {},
        async finish() {
          finishes += 1
          return []
        },
      },
    }
    const events = await collect(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: deps.workspaceRoot,
        onHtl: async () => 'no',
        maxRounds: 1,
      },
      deps,
    )
    expect(finishes).toBe(1)
    const metas = events.filter(
      (e) => e.type === 'block' && e.block.kind === 'meta' && e.block.metaKind === 'file-edits',
    )
    expect(metas).toHaveLength(1)
    const metaIndex = events.indexOf(metas[0]!)
    const answerIndex = events.findIndex(
      (e) => e.type === 'block' && e.block.kind === 'text' && e.block.text === 'echo complete',
    )
    expect(metaIndex).toBeGreaterThan(-1)
    expect(metaIndex).toBeLessThan(answerIndex)
  })
})

describe('the stream finish drives the end of a run', () => {
  const ctx = () => ({
    signal: new AbortController().signal,
    workspaceRoot: process.cwd(),
    onHtl: async () => 'no' as const,
  })

  const finish = (end: 'message_stop' | 'done' | 'completed' | 'eof', stopReason?: string) => ({
    type: 'finish' as const,
    end,
    ...(stopReason ? { stopReason } : {}),
  })

  const runEnd = (runs: RunEndInput[]) =>
    createChain<RunEndInput, void>((i) => {
      runs.push(i)
    })

  it('ends a turn the provider says is finished, without any marker', async () => {
    const messages: LlmMessage[] = []
    const runs: RunEndInput[] = []
    const llm: LlmProvider = {
      async *stream() {
        yield { type: 'text', text: '都完成了。' }
        yield finish('done', 'stop')
      },
    }
    await collect(
      { prompt: 'hello', ...ctx(), messages, tools: () => [] },
      { ...buildDeps(), llm, runEnd: runEnd(runs) },
    )
    // The provider's own `stop` is the terminal signal; the ledger says so.
    expect(runs[0]).toMatchObject({ outcome: 'done', rounds: 1, reason: 'end_turn' })
    expect(messages.some((m) => m.role === 'user' && m.content !== 'hello')).toBe(false)
  })

  it('resumes an answer the output budget cut short', async () => {
    // Anthropic `max_tokens` / chat `length` / Responses `max_output_tokens`:
    // the protocol says the turn did not finish, so the loop continues it.
    const messages: LlmMessage[] = []
    const runs: RunEndInput[] = []
    let calls = 0
    const llm: LlmProvider = {
      async *stream() {
        calls += 1
        if (calls === 1) {
          yield { type: 'text', text: '前半段' }
          yield finish('message_stop', 'max_tokens')
          return
        }
        yield { type: 'text', text: '后半段' }
        yield finish('message_stop', 'end_turn')
      },
    }
    await collect(
      { prompt: 'hello', ...ctx(), messages, tools: () => [] },
      { ...buildDeps(), llm, runEnd: runEnd(runs) },
    )
    expect(calls).toBe(2)
    expect(
      messages.some(
        (m) => m.role === 'user' && typeof m.content === 'string' && m.content.includes('被截断'),
      ),
    ).toBe(true)
    expect(runs[0]).toMatchObject({ outcome: 'done', rounds: 2, reason: 'end_turn' })
    const assistantText = messages
      .filter((m) => m.role === 'assistant')
      .map((m) => ('content' in m && typeof m.content === 'string' ? m.content : ''))
    expect(assistantText).toEqual(['前半段', '后半段'])
  })

  it('resumes a stream that closed before its terminator', async () => {
    const messages: LlmMessage[] = []
    const runs: RunEndInput[] = []
    let calls = 0
    const llm: LlmProvider = {
      async *stream() {
        calls += 1
        if (calls === 1) {
          yield { type: 'text', text: '写到一半' }
          yield finish('eof')
          return
        }
        yield { type: 'text', text: '收尾。' }
        yield finish('message_stop', 'end_turn')
      },
    }
    await collect(
      { prompt: 'hello', ...ctx(), messages, tools: () => [] },
      { ...buildDeps(), llm, runEnd: runEnd(runs) },
    )
    expect(calls).toBe(2)
    expect(runs[0]).toMatchObject({ outcome: 'done', rounds: 2, reason: 'end_turn' })
  })

  it('stops after the resume budget instead of looping on a broken gateway', async () => {
    const messages: LlmMessage[] = []
    const runs: RunEndInput[] = []
    let calls = 0
    const llm: LlmProvider = {
      async *stream() {
        calls += 1
        yield { type: 'text', text: '永远截断' }
        yield finish('eof')
      },
    }
    await collect(
      { prompt: 'hello', ...ctx(), messages, tools: () => [] },
      { ...buildDeps(), llm, runEnd: runEnd(runs) },
    )
    expect(calls).toBe(1 + MAX_STREAM_RESUMES)
    expect(runs[0]).toMatchObject({ outcome: 'done', reason: 'stream_broken' })
  })

  it('keeps the old prose-only rule when a gateway sends no finish item', async () => {
    const messages: LlmMessage[] = []
    const runs: RunEndInput[] = []
    const llm: LlmProvider = {
      async *stream() {
        yield { type: 'text', text: '讲完了。' }
      },
    }
    await collect(
      { prompt: 'hello', ...ctx(), messages, tools: () => [] },
      { ...buildDeps(), llm, runEnd: runEnd(runs) },
    )
    expect(runs[0]).toMatchObject({ outcome: 'done', rounds: 1, reason: 'no_tool_calls' })
  })

  it('executes complete tool calls from a stream that was then cut', async () => {
    const messages: LlmMessage[] = []
    let calls = 0
    const llm: LlmProvider = {
      async *stream() {
        calls += 1
        if (calls === 1) {
          yield { type: 'tool_call', tool: 'misc::echo', args: { text: 'x' }, callId: 'cut-1' }
          yield finish('eof', 'tool_calls')
          return
        }
        yield { type: 'text', text: '完成。' }
        yield finish('message_stop', 'end_turn')
      },
    }
    const events = await collect(
      { prompt: 'hello', ...ctx(), messages, tools: () => [] },
      { ...buildDeps(), llm },
    )
    expect(events.some((e) => e.type === 'block' && e.block.kind === 'tool')).toBe(true)
  })
})

describe('the round cap closes with a summary instead of an empty run', () => {
  const ctx = () => ({
    signal: new AbortController().signal,
    workspaceRoot: process.cwd(),
    onHtl: async () => 'no' as const,
  })

  const finish = (end: 'message_stop' | 'done' | 'completed' | 'eof', stopReason?: string) => ({
    type: 'finish' as const,
    end,
    ...(stopReason ? { stopReason } : {}),
  })

  const echoTool = {
    type: 'function' as const,
    function: {
      name: 'misc::echo',
      description: 'echo',
      parameters: { type: 'object', properties: {} },
    },
  }

  it('warns two rounds ahead, then asks once with the tools gone', async () => {
    const seen: Array<{ tools: number; users: string[] }> = []
    const llm: LlmProvider = {
      async *stream(messages, _signal, tools) {
        seen.push({
          tools: tools?.length ?? 0,
          users: messages.filter((m) => m.role === 'user').map((m) => String(m.content)),
        })
        if (tools && tools.length > 0) {
          yield {
            type: 'tool_call',
            tool: 'misc::echo',
            args: { text: 'x', description: 'echo' },
            callId: `c${seen.length}`,
          }
          yield finish('done', 'tool_calls')
          return
        }
        yield { type: 'text', text: '收尾结论：已查清原因。' }
        yield finish('done', 'stop')
      },
    }
    const events = await collect(
      {
        prompt: 'hello',
        ...ctx(),
        messages: [],
        tools: () => [echoTool],
        maxRounds: 3,
      },
      { ...buildDeps(), llm },
    )
    // Three working rounds, then one closing round with nothing advertised.
    expect(seen.map((s) => s.tools)).toEqual([1, 1, 1, 0])
    // The nudge arrives with two rounds left; the closing prompt at the cap.
    expect(seen[1]!.users.some((u) => u.includes('只剩 2 轮'))).toBe(true)
    expect(seen[3]!.users.some((u) => u.includes('工具已关闭'))).toBe(true)
    const text = events
      .filter((e): e is Extract<AgentEvent, { type: 'block' }> => e.type === 'block')
      .map((e) => (e.block.kind === 'text' ? e.block.text : ''))
      .join('')
    // The work cut at the cap still returns the answer the caller needed.
    expect(text).toContain('收尾结论')
    expect(
      events.some(
        (e) =>
          e.type === 'block' && e.block.kind === 'meta' && e.block.text.includes('最大模型轮数'),
      ),
    ).toBe(true)
  })
})
