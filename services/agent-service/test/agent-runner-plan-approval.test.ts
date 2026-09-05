// AgentRunner 回归：Plan「一次批准后 run 内持续生效」。
// 场景：同一 run 内先后 plan_create（HITL 批准）→ plan_update_todo（应不再触发 HITL）。
import { describe, expect, it, vi } from 'vitest'
import { AgentRunner } from '../src/agents/agent-runner'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/business/llm-provider'
import type { OpenAiTool } from '../src/business/tools/tool-registry'
import { planApprovalRequired } from '../src/business/plans/plan-approval-policy'
import { WAW_TURN_END_JSON } from '@waw/shared-types'

function endedText(s: string): LlmStreamItem {
  return { type: 'text', text: `${s}\n${WAW_TURN_END_JSON}` }
}

class PlanLlm implements LlmProvider {
  private n = 0
  async *stream(
    _messages: LlmMessage[],
    _signal: AbortSignal,
    _tools?: OpenAiTool[],
  ): AsyncIterable<LlmStreamItem> {
    this.n += 1
    if (this.n === 1) {
      // 第一轮：plan_create（待批准）
      yield {
        type: 'tool_call',
        tool: 'cmd::plan::create',
        args: { objective: 'ship' },
        callId: 'c-create',
      }
      return
    }
    if (this.n === 2) {
      // 第二轮：批准后，模型继续更新 todo（应直接执行，不再弹窗）
      yield {
        type: 'tool_call',
        tool: 'cmd::plan::update_todo',
        args: { todoId: 't1', status: 'completed' },
        callId: 'c-update',
      }
      return
    }
    // 第三轮：正常收尾
    yield endedText('done')
  }
}

describe('AgentRunner plan 审批 run 级持续', () => {
  it('plan_create 批准后，同 run 内 plan_update_todo 不再触发 HITL', async () => {
    const executor = {
      call: vi.fn(async (tool: string) => {
        if (tool === 'cmd::plan::create') {
          // 首次：产生审批标记（模拟 plan.tools 在未批准时返回 approval payload）
          return {
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify(
                  planApprovalRequired('create', { objective: 'ship' }, { title: 'Ship' }),
                ),
              },
            ],
          }
        }
        // plan_update_todo：被批准状态下返回成功
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }
      }),
    } as never

    const runner = new AgentRunner(new PlanLlm(), executor)
    const events = []
    for await (const e of runner.run({
      input: '开始',
      sessionId: 's1',
      userId: 'u1',
      signal: new AbortController().signal,
      onHtl: async () => 'approve',
      maxRounds: 4,
    })) {
      events.push(e)
    }

    // 关键断言：只有 plan_create 触发一次 human_in_the_loop
    const hitlEvents = events.filter((e) => e.type === 'human_in_the_loop')
    expect(hitlEvents).toHaveLength(1)
    expect((hitlEvents[0] as { callId: string }).callId).toBe('c-create')

    // plan_update_todo 直接执行并成功（无第二次审批）
    const updateResult = events.filter(
      (e) => e.type === 'tool_result' && (e as { callId: string }).callId === 'c-update',
    )
    expect(updateResult.length).toBe(1)
    const text0 = (updateResult[0] as { result: { content: Array<{ text: string }> } }).result
      .content[0]?.text
    expect(text0).toContain('ok')
  })
})
