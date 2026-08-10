// AgentRunner 单测：token → done、中断静默结束、异常转 error 事件。
import { describe, expect, it } from 'vitest'
import { AgentRunner } from '../src/agents/agent-runner'
import type { LlmProvider } from '../src/business/llm-provider'

class FakeLlm implements LlmProvider {
  constructor(
    private readonly tokens: string[],
    private readonly error?: Error,
  ) {}
  async *stream(_prompt: string, signal: AbortSignal): AsyncIterable<string> {
    for (const t of this.tokens) {
      if (signal.aborted) {
        return
      }
      yield t
    }
    if (this.error) {
      throw this.error
    }
  }
}

class AbortingLlm implements LlmProvider {
  async *stream(_prompt: string, signal: AbortSignal): AsyncIterable<string> {
    yield 'first'
    // 模拟长任务：等待中断
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (signal.aborted) {
      throw new Error('aborted mid-run')
    }
    yield 'second'
  }
}

describe('AgentRunner', () => {
  it('token → done 事件流', async () => {
    const runner = new AgentRunner(new FakeLlm(['hello', ' ', 'world']))
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(events.map((e) => e.type)).toEqual(['token', 'token', 'token', 'done'])
    expect(events[0]).toMatchObject({ type: 'token', text: 'hello' })
    expect(events[events.length - 1]).toMatchObject({ type: 'done' })
  })

  it('中断后静默结束（无 done 无 error）', async () => {
    const runner = new AgentRunner(new AbortingLlm())
    const ac = new AbortController()
    const events = []
    const iter = runner.run({ input: 'hi', signal: ac.signal })
    setTimeout(() => ac.abort(), 10)
    for await (const e of iter) {
      events.push(e)
    }
    // 中断后不再产出 done/error
    expect(events.some((e) => e.type === 'done')).toBe(false)
    expect(events.some((e) => e.type === 'error')).toBe(false)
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
    const runner = new AgentRunner(new FakeLlm(['x']))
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
})
