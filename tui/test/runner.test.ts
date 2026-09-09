// AgentRunner 审批 E=deny+explain 单测：onHtl 非标答文本 → product deny 结果含该文本；
// deny 标准 → denyText；approve → 正常执行（y/n 回归）。
import { describe, expect, it } from 'vitest'
import type { AgentStreamEvent, CallToolResult, PendingHitl } from '@waw/shared-types'
import { SHELL_HITL_APPROVE, SHELL_HITL_DENY, WAW_TURN_END_JSON } from '@waw/shared-types'
import { AgentRunner } from '../src/agent/runner.js'
import { ToolExecutor } from '../src/agent/tools/executor.js'
import { ToolRegistry, type ToolHandler } from '../src/agent/tools/registry.js'
import { SHELL_APPROVAL_REQUIRED } from '../src/agent/tools/shell-policy.js'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/agent/llm.js'
import { layerLogger } from '../src/logging/index.js'

const log = layerLogger('runner-test', 'test', 'basic')

function endedText(s: string): LlmStreamItem {
  return { type: 'text', text: `${s}\n${WAW_TURN_END_JSON}` }
}

/** 按序回放每轮 stream 的脚本 LLM（测试无真实网络）。 */
class ScriptedLlm implements LlmProvider {
  private call = 0
  constructor(private readonly rounds: LlmStreamItem[][]) {}
  async *stream(
    _messages: LlmMessage[],
    _signal: AbortSignal,
    _tools?: unknown,
  ): AsyncIterable<LlmStreamItem> {
    const items = this.rounds[this.call++] ?? []
    for (const it of items) yield it
  }
}

/** shell::exec 假 handler：首次返回黑名单命中标记 → runner 触发审批；重试（已批准）返回执行成功。 */
function shellApprovalHandler(): { handler: ToolHandler; approveCalls: () => number } {
  let calls = 0
  return {
    handler: async (_args, ctx) => {
      calls += 1
      if (calls === 1) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                [SHELL_APPROVAL_REQUIRED]: true,
                command: 'rm -rf *',
                matchedRule: 'rm -rf *',
                reason: 'command blocked by blacklist: rm -rf *',
              }),
            },
          ],
        } satisfies CallToolResult
      }
      // 已批准：runner 以 retryCtx.bypassShellBlacklist 重试
      expect(ctx.bypassShellBlacklist).toBe(true)
      return { content: [{ type: 'text', text: 'executed' }] } satisfies CallToolResult
    },
    approveCalls: () => calls,
  }
}

function makeRunner(rounds: LlmStreamItem[][]): {
  runner: AgentRunner
  approveCalls: () => number
} {
  const reg = new ToolRegistry()
  const { handler, approveCalls } = shellApprovalHandler()
  reg.register(
    {
      name: 'shell::exec',
      description: 'd',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
    } as never,
    handler,
  )
  const exec = new ToolExecutor(reg, log)
  const runner = new AgentRunner(new ScriptedLlm(rounds), exec)
  return { runner, approveCalls }
}

function runCollect(
  runner: AgentRunner,
  onHtl: (h: PendingHitl) => Promise<string>,
): Promise<{ events: AgentStreamEvent[]; hitlSeen: PendingHitl | null }> {
  return (async () => {
    let hitlSeen: PendingHitl | null = null
    const events: AgentStreamEvent[] = []
    for await (const e of runner.run({
      input: 'run it',
      signal: new AbortController().signal,
      onHtl: async (h) => {
        hitlSeen = h
        return onHtl(h)
      },
    })) {
      events.push(e)
    }
    return { events, hitlSeen }
  })()
}

function toolResultOf(
  events: AgentStreamEvent[],
  callId: string,
): Extract<AgentStreamEvent, { type: 'tool_result' }> | undefined {
  return events.find(
    (e): e is Extract<AgentStreamEvent, { type: 'tool_result' }> =>
      e.type === 'tool_result' && e.callId === callId,
  )
}

function textOf(result: CallToolResult): string {
  return result.content.map((c) => (c.type === 'text' ? c.text : JSON.stringify(c.json))).join('\n')
}

const HITL_AND_END: LlmStreamItem[][] = [
  [{ type: 'tool_call', tool: 'shell::exec', args: { command: 'rm -rf *' }, callId: 'c1' }],
  [endedText('done')],
]

describe('AgentRunner shell approval', () => {
  it('E 路径：respondHitl("deny: 因为危险") → product deny 结果 error 含该文本', async () => {
    const { runner } = makeRunner(HITL_AND_END)
    const { events, hitlSeen } = await runCollect(runner, async () => 'deny: 因为危险')
    expect(hitlSeen?.kind).toBe('shell_approval')
    expect(hitlSeen?.shell).toEqual({ command: 'rm -rf *', matchedRule: 'rm -rf *' })
    const tr = toolResultOf(events, 'c1')
    expect(tr).toBeDefined()
    expect(tr!.result.isError).toBe(true)
    expect(textOf(tr!.result)).toBe('deny: 因为危险')
  })

  it('deny 标准：denyText 预置文本（现状回归，E 新增不影响）', async () => {
    const { runner } = makeRunner(HITL_AND_END)
    const { events } = await runCollect(runner, async () => SHELL_HITL_DENY)
    const tr = toolResultOf(events, 'c1')
    expect(tr).toBeDefined()
    expect(tr!.result.isError).toBe(true)
    expect(textOf(tr!.result)).toBe('user denied shell command (blacklist: rm -rf *): rm -rf *')
  })

  it('approve：重置带 bypassShellBlacklist 执行（现状回归）', async () => {
    const { runner, approveCalls } = makeRunner(HITL_AND_END)
    const { events } = await runCollect(runner, async () => SHELL_HITL_APPROVE)
    expect(approveCalls()).toBe(2) // 首查 + 批准重试
    const tr = toolResultOf(events, 'c1')
    expect(tr).toBeDefined()
    expect(tr!.result.isError ?? false).toBe(false)
    expect(textOf(tr!.result)).toBe('executed')
  })
})
