// subagent 工具单测：mock AgentRunner，覆盖单任务、多任务并发、错误聚合。
import { describe, expect, it, vi } from 'vitest'
import { createSubagentHandler, type SubagentToolDeps } from '../src/business/tools/subagent.tool'
import type { AgentRunner } from '../src/agents/agent-runner'
import type { ToolRegistry } from '../src/business/tools/tool-registry'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import type { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { ToolRegistry as RealToolRegistry } from '../src/business/tools/tool-registry'

const ctx = { requestId: 'req', signal: new AbortController().signal }

/** 造一个 async generator 伪装 AgentRunner.run 输出 */
function fakeRunOutput(text: string) {
  return (async function* () {
    yield { type: 'token' as const, text, requestId: 'x' }
    yield { type: 'done' as const, requestId: 'x' }
  })()
}

function makeDeps(
  opts: { run?: (input: string) => AsyncIterable<unknown> } = {},
): SubagentToolDeps {
  const registry = new RealToolRegistry()
  const runner = {
    run: vi.fn((params: { input: string }) => {
      const out = opts.run
        ? opts.run(params.input)
        : fakeRunOutput(`sub result for: ${params.input.slice(0, 20)}`)
      return out
    }),
  } as unknown as AgentRunner
  return {
    runner,
    tools: registry as ToolRegistry,
    pluginHub: {} as PluginHubService,
    settings: {} as WorkspaceSettingsService,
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
})
