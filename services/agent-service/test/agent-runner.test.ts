// AgentRunner 单测：token → done、tool_call 透传、中断静默结束、异常转 error 事件。
import { describe, expect, it } from 'vitest'
import { AgentRunner } from '../src/agents/agent-runner'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/business/llm-provider'
import type { OpenAiTool } from '../src/business/tools/tool-registry'
import { WAW_TURN_END_JSON } from '@waw/shared-types'

function endedText(s: string): LlmStreamItem {
  return { type: 'text', text: `${s}\n${WAW_TURN_END_JSON}` }
}

class FakeLlm implements LlmProvider {
  constructor(
    private readonly items: LlmStreamItem[],
    private readonly error?: Error,
  ) {}
  async *stream(
    _messages: LlmMessage[],
    signal: AbortSignal,
    _tools?: OpenAiTool[],
  ): AsyncIterable<LlmStreamItem> {
    for (const it of this.items) {
      if (signal.aborted) {
        return
      }
      yield it
    }
    if (this.error) {
      throw this.error
    }
  }
}

function text(t: string): LlmStreamItem {
  return { type: 'text', text: t }
}

class AbortingLlm implements LlmProvider {
  async *stream(_messages: LlmMessage[], signal: AbortSignal): AsyncIterable<LlmStreamItem> {
    yield text('first')
    // 模拟长任务：等待中断
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (signal.aborted) {
      throw new Error('aborted mid-run')
    }
    yield text('second')
  }
}

describe('AgentRunner', () => {
  it('token → done 事件流', async () => {
    const runner = new AgentRunner(new FakeLlm([text('hello'), text(' '), endedText('world')]))
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(events.map((e) => e.type)).toEqual(['token', 'token', 'token', 'done'])
    expect(events[0]).toMatchObject({ type: 'token', text: 'hello' })
    expect(
      events
        .filter((e) => e.type === 'token')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).not.toContain('$waw')
    expect(events[events.length - 1]).toMatchObject({ type: 'done' })
  })

  it('中断后产出 interrupted（无 done 无 error）', async () => {
    const runner = new AgentRunner(new AbortingLlm())
    const ac = new AbortController()
    const events = []
    const iter = runner.run({
      input: 'hi',
      sessionId: 's1',
      signal: ac.signal,
      interruptReason: 'user_interrupt',
    })
    setTimeout(() => ac.abort(), 10)
    for await (const e of iter) {
      events.push(e)
    }
    expect(events.some((e) => e.type === 'done')).toBe(false)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    const interrupted = events.find((e) => e.type === 'interrupted')
    expect(interrupted).toMatchObject({
      type: 'interrupted',
      sessionId: 's1',
      reason: 'user_interrupt',
    })
  })

  it('history 回喂：初始 messages 含历史 + 本轮 input', async () => {
    const seen: LlmMessage[][] = []
    class CaptureLlm implements LlmProvider {
      async *stream(messages: LlmMessage[], _signal: AbortSignal): AsyncIterable<LlmStreamItem> {
        seen.push([...messages])
        yield endedText('ok')
      }
    }
    const runner = new AgentRunner(new CaptureLlm())
    const events = []
    for await (const e of runner.run({
      input: '新问题',
      history: [
        { role: 'user', content: '旧问' },
        { role: 'assistant', content: '旧答' },
      ],
      signal: new AbortController().signal,
    })) {
      events.push(e)
    }
    expect(seen[0]).toEqual([
      { role: 'user', content: '旧问' },
      { role: 'assistant', content: '旧答' },
      { role: 'user', content: '新问题' },
    ])
    expect(events.map((e) => e.type)).toEqual(['token', 'done'])
  })

  it('LLM 抛错转 error 事件', async () => {
    const runner = new AgentRunner(new FakeLlm([], new Error('boom')))
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    const err = events.find((e) => e.type === 'error')
    expect(err).toBeDefined()
    expect(err && err.type === 'error' && err.message).toBe('boom')
  })

  it('requestId 贯穿事件', async () => {
    const runner = new AgentRunner(new FakeLlm([endedText('x')]))
    const events = []
    for await (const e of runner.run({
      input: 'hi',
      requestId: 'req-123',
      signal: new AbortController().signal,
    })) {
      events.push(e)
    }
    expect(events.every((e) => (e as { requestId: string }).requestId === 'req-123')).toBe(true)
  })

  it('tools 为函数时每轮 LLM 调用前重取', async () => {
    let n = 0
    const seenLengths: number[] = []
    class CaptureToolsLlm implements LlmProvider {
      async *stream(
        _messages: LlmMessage[],
        _signal: AbortSignal,
        tools?: OpenAiTool[],
      ): AsyncIterable<LlmStreamItem> {
        seenLengths.push(tools?.length ?? 0)
        n += 1
        if (n === 1) {
          yield {
            type: 'tool_call',
            tool: 'noop',
            args: {},
            callId: 'c1',
          }
          return
        }
        yield endedText('done')
      }
    }
    const toolsList: OpenAiTool[] = []
    const runner = new AgentRunner(new CaptureToolsLlm(), {
      call: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    } as never)
    for await (const _ of runner.run({
      input: 'hi',
      signal: new AbortController().signal,
      tools: () => {
        toolsList.push({
          type: 'function',
          function: { name: `t${toolsList.length}`, parameters: { type: 'object' } },
        })
        return [...toolsList]
      },
      maxRounds: 3,
    })) {
      /* drain */
    }
    expect(seenLengths.length).toBeGreaterThanOrEqual(2)
    expect(seenLengths[1]).toBeGreaterThan(seenLengths[0]!)
  })

  it('无结束契约则催促续跑，写出契约后 done', async () => {
    let n = 0
    class TwoShotLlm implements LlmProvider {
      async *stream(messages: LlmMessage[]): AsyncIterable<LlmStreamItem> {
        n += 1
        if (n === 1) {
          yield text('还在做')
          return
        }
        expect(
          messages.some((m) => m.role === 'user' && String(m.content).includes('waw:protocol')),
        ).toBe(true)
        yield endedText('做完了')
      }
    }
    const runner = new AgentRunner(new TwoShotLlm())
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(n).toBe(2)
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1)
    const body = events
      .filter((e): e is { type: 'token'; text: string } => e.type === 'token')
      .map((e) => e.text)
      .join('')
    expect(body).toContain('还在做')
    expect(body).toContain('做完了')
    expect(body).not.toContain('$waw')
  })

  it('空流（无 token）立即 error，不静默 nudge 后 done', async () => {
    const runner = new AgentRunner(new FakeLlm([]))
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'error' })
    expect(events[0] && events[0].type === 'error' && events[0].message).toMatch(/empty stream/i)
  })

  it('催促次数用尽后强制 done', async () => {
    class NeverEndLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        yield text('嗯')
      }
    }
    const runner = new AgentRunner(new NeverEndLlm())
    const events = []
    for await (const e of runner.run({
      input: 'hi',
      signal: new AbortController().signal,
      maxTurnNudges: 2,
    })) {
      events.push(e)
    }
    expect(events.at(-1)).toMatchObject({ type: 'done' })
    expect(events.filter((e) => e.type === 'token').length).toBeGreaterThanOrEqual(2)
  })
})
