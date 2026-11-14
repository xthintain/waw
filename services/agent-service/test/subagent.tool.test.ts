// subagent 工具单测：mock AgentRunner，覆盖单任务、多任务并发、错误聚合。
import { describe, expect, it, vi } from 'vitest'
import {
  createSubagentHandler,
  type SubagentToolDeps,
} from '../src/business/tools/builtin/subagent.tool'
import type { AgentRunner } from '../src/agents/agent-runner'
import type { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import type { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import type { LlmHubService } from '../src/business/llm-hub/llm-hub.service'
import { ToolRegistry as RealToolRegistry } from '../src/business/tools/surface/tool-registry'
import { SUBAGENT_MAX_ROUNDS } from '../src/business/prompts/subagent-limits'

const ctx = { requestId: 'req', signal: new AbortController().signal }

/** 造一个 async generator 伪装 AgentRunner.run 输出 */
function fakeRunOutput(text: string) {
  return (async function* () {
    yield { type: 'token' as const, text, requestId: 'x' }
    yield { type: 'done' as const, requestId: 'x' }
  })()
}

function makeDeps(
  opts: {
    run?: (input: string) => AsyncIterable<unknown>
    capture?: { params?: Record<string, unknown> }
    llmHub?: LlmHubService
    /** Leave the child's message history empty (no assistant fallback text). */
    noMessages?: boolean
  } = {},
): SubagentToolDeps {
  const registry = new RealToolRegistry()
  const runner = {
    run: vi.fn((params: Record<string, unknown>) => {
      if (opts.capture) opts.capture.params = params
      if (!opts.noMessages) {
        const onMessagesUpdate = params.onMessagesUpdate as ((msgs: unknown[]) => void) | undefined
        onMessagesUpdate?.([
          { role: 'user', content: String(params.input ?? '') },
          { role: 'assistant', content: 'from-messages' },
        ])
      }
      const out = opts.run
        ? opts.run(String(params.input ?? ''))
        : fakeRunOutput(`sub result for: ${String(params.input ?? '').slice(0, 20)}`)
      return out
    }),
  } as unknown as AgentRunner
  return {
    runner,
    tools: registry as ToolRegistry,
    pluginHub: {} as PluginHubService,
    settings: {} as WorkspaceSettingsService,
    llmHub: opts.llmHub,
  }
}

describe('subagent 工具', () => {
  it('单任务 task 返回结果', async () => {
    const deps = makeDeps()
    const handler = createSubagentHandler(deps)
    const res = await handler({ task: { prompt: '分析这份日志' } }, ctx)
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.count).toBe(1)
    expect(t.results[0].ok).toBe(true)
    expect(t.results[0].text).toContain('sub result')
  })

  it('多任务并发返回全部结果', async () => {
    const deps = makeDeps()
    const handler = createSubagentHandler(deps)
    const res = await handler(
      {
        tasks: [
          { id: 'a', prompt: 'task a' },
          { id: 'b', prompt: 'task b' },
        ],
        concurrency: 2,
      },
      ctx,
    )
    expect(res.isError).toBeFalsy()
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.count).toBe(2)
    expect(t.results.map((r: { id: string }) => r.id).sort()).toEqual(['a', 'b'])
  })

  it('子 agent 运行报错时聚合 error', async () => {
    const deps = makeDeps({
      run: () =>
        (async function* () {
          yield { type: 'error' as const, message: 'llm failed', requestId: 'x' }
        })(),
    })
    const handler = createSubagentHandler(deps)
    const res = await handler({ task: { prompt: 'boom' } }, ctx)
    expect(res.isError).toBeFalsy() // 单任务错误聚合到 results
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.results[0].ok).toBe(false)
    expect(t.results[0].error).toContain('llm failed')
  })

  it('无任务时报错', async () => {
    const deps = makeDeps()
    const handler = createSubagentHandler(deps)
    const res = await handler({}, ctx)
    expect(res.isError).toBe(true)
  })

  it('未知 modelId 直接失败并提示 list_models', async () => {
    const llmHub = {
      resolveHubModelRef: vi.fn(async () => null),
    } as unknown as LlmHubService
    const deps = makeDeps({ llmHub })
    const handler = createSubagentHandler(deps)
    const res = await handler({ task: { prompt: 'x', modelId: 'not-a-model' } }, ctx)
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.results[0].ok).toBe(false)
    expect(t.results[0].error).toContain('llm::list_models')
  })

  it('上游模型名解析为 Hub id，并使用隔离 sessionId', async () => {
    const capture: { params?: Record<string, unknown> } = {}
    const llmHub = {
      resolveHubModelRef: vi.fn(async (ref?: string) =>
        ref === 'gpt-5.5' ? 'hub-uuid' : 'hub-uuid',
      ),
    } as unknown as LlmHubService
    const deps = makeDeps({ capture, llmHub })
    const handler = createSubagentHandler(deps)
    await handler({ task: { prompt: 'x', modelId: 'gpt-5.5' } }, ctx)
    expect(capture.params?.sessionId).toMatch(/^subagent:/)
    expect((capture.params?.llmOptions as { hubModelId?: string }).hubModelId).toBe('hub-uuid')
  })

  it('无文本时返回诊断：工具调用数与结束原因', async () => {
    const deps = makeDeps({
      noMessages: true,
      run: () =>
        (async function* () {
          yield { type: 'tool_call' as const, requestId: 'x', tool: 'shell::exec', args: {} }
          yield { type: 'tool_call' as const, requestId: 'x', tool: 'fs::read', args: {} }
          yield { type: 'done' as const, requestId: 'x', reason: 'max_rounds' }
        })(),
    })
    const handler = createSubagentHandler(deps)
    const res = await handler({ task: { prompt: 'silent' } }, ctx)
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.results[0].ok).toBe(true)
    expect(t.results[0].empty).toBe(true)
    expect(t.results[0].toolCalls).toBe(2)
    expect(t.results[0].text).toContain('2 次工具调用')
    expect(t.results[0].text).toContain('max_rounds')
  })

  it('有文本时不标记 empty', async () => {
    const deps = makeDeps()
    const handler = createSubagentHandler(deps)
    const res = await handler({ task: { prompt: 'ok' } }, ctx)
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.results[0].empty).toBeUndefined()
  })

  it('无 token 时回退 assistant.content', async () => {
    const deps = makeDeps({
      run: () =>
        (async function* () {
          yield { type: 'done' as const, requestId: 'x' }
        })(),
    })
    const handler = createSubagentHandler(deps)
    const res = await handler({ task: { prompt: 'silent' } }, ctx)
    const t = JSON.parse(String(res.content[0]?.text))
    expect(t.results[0].ok).toBe(true)
    expect(t.results[0].text).toBe('from-messages')
  })
})

describe('subagent 轮数预算', () => {
  it('固定平台上限 100 轮，不接受调用方传入的 maxRounds', async () => {
    const capture: { params?: Record<string, unknown> } = {}
    const handler = createSubagentHandler(makeDeps({ capture }))
    await handler({ task: { prompt: 'x', maxRounds: 20 } }, ctx)
    expect(capture.params?.maxRounds).toBe(SUBAGENT_MAX_ROUNDS)
    expect(SUBAGENT_MAX_ROUNDS).toBe(100)
  })
})
