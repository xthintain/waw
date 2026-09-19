// P4 工具循环单测：LLM 产 tool_call → executor 执行 → tool_result 回喂 → 下一轮 LLM 产文本 → done。
// 覆盖：工具循环、HITL 暂停、无 executor 降级、maxRounds 防失控、中断。
import { describe, expect, it, vi } from 'vitest'
import { AgentRunner } from '../src/agents/agent-runner'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/business/llm-provider'
import type { OpenAiTool } from '../src/business/tools/tool-registry'
import { ToolExecutor } from '../src/business/tools/tool-executor'
import { ToolRegistry } from '../src/business/tools/tool-registry'
import { registerBuiltinTools } from '../src/business/tools'
import pino from 'pino'
import { WAW_TURN_END_JSON, type AgentStreamEvent } from '@waw/shared-types'

function endedText(s: string): LlmStreamItem {
  return { type: 'text', text: `${s}\n${WAW_TURN_END_JSON}` }
}

const silent = pino({ level: 'silent' })
const echoTool: OpenAiTool = {
  type: 'function',
  function: {
    name: 'misc::echo',
    description: 'misc::echo',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
}

/** 多轮 LLM：无 tool 结果回喂时产 tool_call(echo)；有 tool 结果回喂时产最终文本。 */
class LoopLlm implements LlmProvider {
  async *stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    _tools?: OpenAiTool[],
  ): AsyncIterable<LlmStreamItem> {
    const hasToolResult = messages.some((m) => m.role === 'tool')
    if (signal.aborted) return
    if (!hasToolResult) {
      yield { type: 'tool_call', tool: 'misc::echo', args: { text: 'hello' }, callId: 'c1' }
    } else {
      yield endedText('完成')
    }
  }
}

/** 总是产 tool_call 的 LLM，用于测 maxRounds 防失控。 */
class AlwaysToolLlm implements LlmProvider {
  async *stream(_m: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
    if (!signal.aborted)
      yield { type: 'tool_call', tool: 'misc::echo', args: { text: 'x' }, callId: 'c' }
  }
}

function realExecutor(): ToolExecutor {
  const r = new ToolRegistry()
  registerBuiltinTools(r)
  return new ToolExecutor(r, silent)
}

async function events(runner: AgentRunner, params: Parameters<AgentRunner['run']>[0]) {
  const out: AgentStreamEvent[] = []
  for await (const e of runner.run(params)) {
    out.push(e)
  }
  return out
}

describe('AgentRunner 工具循环 (P4)', () => {
  it('tool_call → 执行 → tool_result → 回喂 → 第二轮文本 → done', async () => {
    const runner = new AgentRunner(new LoopLlm(), realExecutor())
    const evs = await events(runner, {
      input: 'hi',
      signal: new AbortController().signal,
      tools: [echoTool],
    })
    const types = evs.map((e) => e.type)
    expect(types).toEqual(['tool_call', 'tool_result', 'token', 'done'])
    expect(evs[0]).toMatchObject({ type: 'tool_call', tool: 'misc::echo', callId: 'c1' })
    expect(evs[1]).toMatchObject({ type: 'tool_result', callId: 'c1' })
    expect(evs[2]).toMatchObject({ type: 'token', text: '完成' })
  })

  it('正文结束契约优先终止整个 run，不执行同一响应中的 tool_call', async () => {
    class ContractThenToolLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        yield endedText('已经完成')
        yield { type: 'tool_call', tool: 'misc::echo', args: { text: '不应执行' }, callId: 'late' }
      }
    }
    const executor = { call: vi.fn() }
    const runner = new AgentRunner(new ContractThenToolLlm(), executor as unknown as ToolExecutor)
    const evs = await events(runner, {
      input: 'hi',
      signal: new AbortController().signal,
      tools: [echoTool],
    })

    expect(evs.map((e) => e.type)).toEqual(['token', 'done'])
    expect(executor.call).not.toHaveBeenCalled()
  })

  it('thinking 中的结束契约也终止整个 run，并丢弃此前缓存的 tool_call', async () => {
    class ToolThenThinkingContractLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        yield { type: 'tool_call', tool: 'misc::echo', args: { text: '不应执行' }, callId: 'early' }
        yield { type: 'thinking', text: `思考完成\n${WAW_TURN_END_JSON}` }
      }
    }
    const executor = { call: vi.fn() }
    const runner = new AgentRunner(
      new ToolThenThinkingContractLlm(),
      executor as unknown as ToolExecutor,
    )
    const evs = await events(runner, {
      input: 'hi',
      signal: new AbortController().signal,
      tools: [echoTool],
    })

    expect(evs.map((e) => e.type)).toEqual(['thinking', 'done'])
    expect(evs[0]).toMatchObject({ type: 'thinking', text: '思考完成' })
    expect(executor.call).not.toHaveBeenCalled()
  })

  it('命中结束契约后关闭当前上游生成器', async () => {
    const closed = vi.fn()
    class CloseAwareLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        try {
          yield { type: 'thinking', text: WAW_TURN_END_JSON }
          yield { type: 'thinking', text: '不应继续消费' }
        } finally {
          closed()
        }
      }
    }
    const runner = new AgentRunner(new CloseAwareLlm())
    const evs = await events(runner, {
      input: 'hi',
      signal: new AbortController().signal,
    })

    expect(evs.map((e) => e.type)).toEqual(['done'])
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('HITL：human_input 产 human_in_the_loop，onHtl 返回后回喂继续', async () => {
    const htlTool: OpenAiTool = {
      type: 'function',
      function: {
        name: 'misc::ask_human',
        description: 'ask human',
        parameters: {
          type: 'object',
          properties: { prompt: { type: 'string' } },
          required: ['prompt'],
        },
      },
    }
    class HtlLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        if (signal.aborted) return
        const hasToolResult = messages.some((m) => m.role === 'tool')
        if (!hasToolResult) {
          yield {
            type: 'tool_call',
            tool: 'misc::ask_human',
            args: { prompt: '确认?' },
            callId: 'h1',
          }
        } else {
          yield endedText('ok')
        }
      }
    }
    const onHtl = vi.fn().mockResolvedValue('yes')
    const runner = new AgentRunner(new HtlLlm(), realExecutor())
    const evs = await events(runner, {
      input: 'go',
      signal: new AbortController().signal,
      tools: [htlTool],
      onHtl,
    })
    const types = evs.map((e) => e.type)
    expect(types).toEqual(['tool_call', 'human_in_the_loop', 'tool_result', 'token', 'done'])
    expect(evs[1]).toMatchObject({ type: 'human_in_the_loop', callId: 'h1', prompt: '确认?' })
    expect(onHtl).toHaveBeenCalledWith({ callId: 'h1', prompt: '确认?', kind: 'prompt' })
    // HITL 回喂的 tool_result 内容是 onHtl 返回值
    expect(
      (evs[2] as { result: { content: Array<{ text: string }> } }).result.content[0].text,
    ).toBe('yes')
  })

  it('HITL：ui::present 产 kind=present，选择 JSON 回喂', async () => {
    const presentTool: OpenAiTool = {
      type: 'function',
      function: {
        name: 'ui::present',
        description: 'present',
        parameters: {
          type: 'object',
          properties: { items: { type: 'array' } },
          required: ['items'],
        },
      },
    }
    class PresentLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        if (signal.aborted) return
        const hasToolResult = messages.some((m) => m.role === 'tool')
        if (!hasToolResult) {
          yield {
            type: 'tool_call',
            tool: 'ui::present',
            args: {
              prompt: '选图',
              items: [{ kind: 'mermaid', title: '流', mermaid: 'graph TD; A-->B' }],
            },
            callId: 'p1',
          }
        } else {
          yield endedText('ok')
        }
      }
    }
    const choice = JSON.stringify({
      action: 'select',
      selected: ['i1'],
      titles: ['流'],
      comment: '换一张侧面的',
    })
    const onHtl = vi.fn().mockResolvedValue(choice)
    const runner = new AgentRunner(new PresentLlm(), realExecutor())
    const evs = await events(runner, {
      input: 'go',
      signal: new AbortController().signal,
      tools: [presentTool],
      onHtl,
      userId: 'u1',
    })
    expect(evs.map((e) => e.type)).toEqual([
      'tool_call',
      'human_in_the_loop',
      'tool_result',
      'token',
      'done',
    ])
    expect(evs[1]).toMatchObject({
      type: 'human_in_the_loop',
      callId: 'p1',
      kind: 'present',
      prompt: '选图',
    })
    expect(onHtl).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'present',
        present: expect.objectContaining({
          items: [
            expect.objectContaining({
              kind: 'mermaid',
              id: 'i1',
              provenance: expect.objectContaining({ origin: 'inline' }),
            }),
          ],
        }),
      }),
    )
    const raw = (evs[2] as { result: { content: Array<{ text: string }> } }).result.content[0].text
    const parsed = JSON.parse(raw) as {
      action: string
      selected: string[]
      comment?: string
      titles?: string[]
      items: Array<{ id: string }>
    }
    expect(parsed.action).toBe('select')
    expect(parsed.selected).toEqual(['i1'])
    expect(parsed.comment).toBe('换一张侧面的')
    expect(parsed.titles).toEqual(['流'])
    expect(parsed.items[0]?.id).toBe('i1')
  })

  it('shell_exec 黑名单：HITL 批准后带 bypass 重试执行', async () => {
    const shellTool: OpenAiTool = {
      type: 'function',
      function: {
        name: 'shell::exec',
        description: 'shell',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string' } },
          required: ['command'],
        },
      },
    }
    class ShellLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        if (signal.aborted) return
        const hasToolResult = messages.some((m) => m.role === 'tool')
        if (!hasToolResult) {
          yield {
            type: 'tool_call',
            tool: 'shell::exec',
            args: { command: 'sudo apt update' },
            callId: 's1',
          }
        } else {
          yield endedText('done')
        }
      }
    }
    let calls = 0
    const executor = {
      call: vi.fn(
        async (_name: string, _args: unknown, ctx: { bypassShellBlacklist?: boolean }) => {
          calls += 1
          if (!ctx.bypassShellBlacklist) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    __waw_shell_approval_required__: true,
                    command: 'sudo apt update',
                    matchedRule: 'sudo *',
                    reason: 'command blocked by blacklist: sudo *',
                  }),
                },
              ],
            }
          }
          return {
            content: [
              { type: 'text' as const, text: JSON.stringify({ exitCode: 0, stdout: 'ok' }) },
            ],
          }
        },
      ),
    }
    const onHtl = vi.fn().mockResolvedValue('approve')
    const runner = new AgentRunner(new ShellLlm(), executor as unknown as ToolExecutor)
    const evs = await events(runner, {
      input: 'run',
      signal: new AbortController().signal,
      tools: [shellTool],
      onHtl,
    })
    expect(evs.map((e) => e.type)).toEqual([
      'tool_call',
      'human_in_the_loop',
      'tool_result',
      'token',
      'done',
    ])
    expect(evs[1]).toMatchObject({
      type: 'human_in_the_loop',
      kind: 'shell_approval',
      shell: { command: 'sudo apt update', matchedRule: 'sudo *' },
    })
    expect(onHtl).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'shell_approval', callId: 's1' }),
    )
    expect(calls).toBe(2)
    expect(executor.call.mock.calls[1][2]).toMatchObject({ bypassShellBlacklist: true })
  })

  it('shell_exec 黑名单：HITL 拒绝则 tool_result 报错且不二次执行', async () => {
    const shellTool: OpenAiTool = {
      type: 'function',
      function: {
        name: 'shell::exec',
        description: 'shell',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string' } },
          required: ['command'],
        },
      },
    }
    class ShellLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        if (signal.aborted) return
        if (!messages.some((m) => m.role === 'tool')) {
          yield {
            type: 'tool_call',
            tool: 'shell::exec',
            args: { command: 'rm -rf /' },
            callId: 's2',
          }
        } else {
          yield endedText('denied-handled')
        }
      }
    }
    const executor = {
      call: vi.fn(async () => ({
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              __waw_shell_approval_required__: true,
              command: 'rm -rf /',
              matchedRule: 'rm -rf *',
              reason: 'command blocked by blacklist: rm -rf *',
            }),
          },
        ],
      })),
    }
    const onHtl = vi.fn().mockResolvedValue('deny')
    const runner = new AgentRunner(new ShellLlm(), executor as unknown as ToolExecutor)
    const evs = await events(runner, {
      input: 'run',
      signal: new AbortController().signal,
      tools: [shellTool],
      onHtl,
    })
    expect(executor.call).toHaveBeenCalledTimes(1)
    const tr = evs.find((e) => e.type === 'tool_result') as
      { result: { isError?: boolean; content: Array<{ text: string }> } } | undefined
    expect(tr?.result.isError).toBe(true)
    expect(tr?.result.content[0].text).toMatch(/user denied/)
  })

  it('switch_workspace：HITL 批准后带 workspaceSwitchApproved 重试', async () => {
    const wsTool: OpenAiTool = {
      type: 'function',
      function: {
        name: 'workspace::switch',
        description: 'switch',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    }
    class WsLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        if (signal.aborted) return
        if (!messages.some((m) => m.role === 'tool')) {
          yield {
            type: 'tool_call',
            tool: 'workspace::switch',
            args: { path: '/new/root', reason: 'demo' },
            callId: 'w1',
          }
        } else {
          yield endedText('switched')
        }
      }
    }
    let calls = 0
    const executor = {
      call: vi.fn(
        async (_name: string, _args: unknown, ctx: { workspaceSwitchApproved?: boolean }) => {
          calls += 1
          if (!ctx.workspaceSwitchApproved) {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify({
                    __waw_workspace_switch_approval_required__: true,
                    from: '/old/root',
                    to: '/new/root',
                    reason: 'demo',
                  }),
                },
              ],
            }
          }
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({
                  previous: '/old/root',
                  workspaceRoot: '/new/root',
                  approved: true,
                }),
              },
            ],
          }
        },
      ),
    }
    const onHtl = vi.fn().mockResolvedValue('approve')
    const runner = new AgentRunner(new WsLlm(), executor as unknown as ToolExecutor)
    const evs = await events(runner, {
      input: 'run',
      signal: new AbortController().signal,
      tools: [wsTool],
      onHtl,
    })
    expect(evs.map((e) => e.type)).toEqual([
      'tool_call',
      'human_in_the_loop',
      'tool_result',
      'token',
      'done',
    ])
    expect(evs[1]).toMatchObject({
      type: 'human_in_the_loop',
      kind: 'workspace_switch',
      workspace: { from: '/old/root', to: '/new/root', reason: 'demo' },
    })
    expect(calls).toBe(2)
    expect(executor.call.mock.calls[1][2]).toMatchObject({ workspaceSwitchApproved: true })
  })

  it('switch_workspace：HITL 拒绝则不二次执行', async () => {
    const wsTool: OpenAiTool = {
      type: 'function',
      function: {
        name: 'workspace::switch',
        description: 'switch',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    }
    class WsLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        if (signal.aborted) return
        if (!messages.some((m) => m.role === 'tool')) {
          yield {
            type: 'tool_call',
            tool: 'workspace::switch',
            args: { path: '/new/root' },
            callId: 'w2',
          }
        } else {
          yield endedText('denied-handled')
        }
      }
    }
    const executor = {
      call: vi.fn(async () => ({
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              __waw_workspace_switch_approval_required__: true,
              from: '/old/root',
              to: '/new/root',
            }),
          },
        ],
      })),
    }
    const onHtl = vi.fn().mockResolvedValue('deny')
    const runner = new AgentRunner(new WsLlm(), executor as unknown as ToolExecutor)
    const evs = await events(runner, {
      input: 'run',
      signal: new AbortController().signal,
      tools: [wsTool],
      onHtl,
    })
    expect(executor.call).toHaveBeenCalledTimes(1)
    const tr = evs.find((e) => e.type === 'tool_result') as
      { result: { isError?: boolean; content: Array<{ text: string }> } } | undefined
    expect(tr?.result.isError).toBe(true)
    expect(tr?.result.content[0].text).toMatch(/user denied workspace switch/)
  })

  it('无 executor：tool_call 降级为 isError tool_result，仍继续循环到完成', async () => {
    const runner = new AgentRunner(new LoopLlm()) // 无 executor
    const evs = await events(runner, {
      input: 'hi',
      signal: new AbortController().signal,
      tools: [echoTool],
    })
    const tr = evs.find((e) => e.type === 'tool_result') as
      { result: { isError?: boolean } } | undefined
    expect(tr?.result.isError).toBe(true)
    // LoopLlm 看到 tool 结果（unavailable 文本回喂）后第二轮产文本 done
    expect(evs.at(-1)).toMatchObject({ type: 'done' })
  })

  it('maxRounds 防失控：LLM 永远产 tool_call 时到上限后 done', async () => {
    const runner = new AgentRunner(new AlwaysToolLlm(), realExecutor())
    const evs = await events(runner, {
      input: 'hi',
      signal: new AbortController().signal,
      tools: [echoTool],
      maxRounds: 3,
    })
    // 3 轮 tool_call/tool_result 后到 maxRounds，诚实 done
    const toolCalls = evs.filter((e) => e.type === 'tool_call').length
    expect(toolCalls).toBe(3)
    expect(evs.at(-1)).toMatchObject({ type: 'done' })
  })

  it('中断在工具循环中生效', async () => {
    const runner = new AgentRunner(new AlwaysToolLlm(), realExecutor())
    const ac = new AbortController()
    const out: AgentStreamEvent[] = []
    const iter = runner.run({ input: 'hi', signal: ac.signal, tools: [echoTool], maxRounds: 100 })
    let i = 0
    for await (const e of iter) {
      out.push(e)
      if (++i === 2) ac.abort()
    }
    expect(out.some((e) => e.type === 'done')).toBe(false)
  })
})
