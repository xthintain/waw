// AgentRunner 单测：token → done、tool_call 透传、中断静默结束、异常转 error 事件。
import { describe, expect, it } from 'vitest'
import type { AgentStreamEvent } from '@waw/shared-types'
import { AgentRunner } from '../src/agents/agent-runner'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/business/llm-provider'
import type { OpenAiTool } from '../src/business/tools/surface/tool-registry'

function reply(s: string): LlmStreamItem {
  return { type: 'text', text: s }
}

function finish(end: 'message_stop' | 'done' | 'eof', stopReason?: string): LlmStreamItem {
  return { type: 'finish', end, ...(stopReason ? { stopReason } : {}) }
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
    const runner = new AgentRunner(new FakeLlm([text('hello'), text(' '), reply('world')]))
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
        yield reply('ok')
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
    const runner = new AgentRunner(new FakeLlm([reply('x')]))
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
        yield reply('done')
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

  it('onContextLimit 被 await，压缩后的消息直接进入本轮下一轮调用', async () => {
    // 硬上限改为 run 内阻塞压缩：回调返回前不得开始下一轮，且它就地替换的
    // messages 就是下一轮要发的上下文（不再中断 run 再续跑）。
    let n = 0
    const seen: LlmMessage[][] = []
    class ToolThenReplyLlm implements LlmProvider {
      async *stream(messages: LlmMessage[]): AsyncIterable<LlmStreamItem> {
        seen.push([...messages])
        n += 1
        if (n === 1) {
          yield { type: 'tool_call', tool: 'noop', args: {}, callId: 'c1' }
          return
        }
        yield reply('continued')
      }
    }
    let callbackDone = false
    const runner = new AgentRunner(new ToolThenReplyLlm(), {
      call: async () => ({ content: [{ type: 'text', text: 'tool out' }] }),
    } as never)
    const events: AgentStreamEvent[] = []
    for await (const e of runner.run({
      input: 'hi',
      signal: new AbortController().signal,
      onContextLimit: async (messages) => {
        expect(seen.length).toBe(1)
        await new Promise((r) => setTimeout(r, 5))
        messages.splice(0, messages.length, { role: 'user', content: '[压缩摘要]' })
        callbackDone = true
        return true
      },
    })) {
      events.push(e)
    }
    expect(callbackDone).toBe(true)
    expect(seen[1]).toEqual([{ role: 'user', content: '[压缩摘要]' }])
    expect(events.some((e) => e.type === 'token')).toBe(true)
  })

  it('输出预算截断的流会续跑，end_turn 才 done', async () => {
    // Anthropic `max_tokens`（/ chat `length` / Responses `max_output_tokens`）
    // 是协议在说「这一轮没写完」，不是模型主动结束。
    let n = 0
    class TruncatedThenDoneLlm implements LlmProvider {
      async *stream(messages: LlmMessage[]): AsyncIterable<LlmStreamItem> {
        n += 1
        if (n === 1) {
          yield text('还在做')
          yield finish('message_stop', 'max_tokens')
          return
        }
        expect(
          messages.some((m) => m.role === 'user' && String(m.content).includes('被截断')),
        ).toBe(true)
        yield reply('做完了')
        yield finish('message_stop', 'end_turn')
      }
    }
    const runner = new AgentRunner(new TruncatedThenDoneLlm())
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(n).toBe(2)
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'end_turn' })
    const body = events
      .filter((e): e is { type: 'token'; text: string } => e.type === 'token')
      .map((e) => e.text)
      .join('')
    expect(body).toContain('还在做')
    expect(body).toContain('做完了')
  })

  it('空流（无 token）立即 error', async () => {
    const runner = new AgentRunner(new FakeLlm([]))
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'error' })
    expect(events[0] && events[0].type === 'error' && events[0].message).toMatch(/empty stream/i)
  })

  it('连续断流的续跑次数用尽后 done，不无限循环', async () => {
    let n = 0
    class BrokenLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        n += 1
        yield text('嗯')
        yield finish('eof')
      }
    }
    const runner = new AgentRunner(new BrokenLlm())
    const events = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }
    expect(n).toBe(4) // 1 + MAX_STREAM_RESUMES (3)
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'eof' })
    expect(events.filter((e) => e.type === 'token').length).toBeGreaterThanOrEqual(2)
  })
})

describe('LLM 请求被上游掐断', () => {
  it('原样重发：先 retract 半截输出，再继续同一轮', async () => {
    const waits: number[] = []
    let attempts = 0
    class FlakyLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        attempts += 1
        if (attempts < 3) {
          yield text('半截答案 ')
          throw new Error(
            'LLM stream error: 商汤小浣熊: connection lost mid-reply (The operation timed out.) (api_error)',
          )
        }
        yield text('最终答案')
        yield finish('message_stop', 'end_turn')
      }
    }
    const runner = new AgentRunner(new FlakyLlm())
    const events: AgentStreamEvent[] = []
    for await (const e of runner.run({
      input: 'hi',
      signal: new AbortController().signal,
      llmRetry: {
        wait: async (ms: number) => {
          waits.push(ms)
        },
      },
    })) {
      events.push(e)
    }

    expect(attempts).toBe(3)
    // 3s then 6s: first wait 3s, doubling, capped at 30s.
    expect(waits).toEqual([3000, 6000])
    const retracts = events.filter((e) => e.type === 'retract')
    expect(retracts).toHaveLength(2)
    // The rendered block drops the trailing space sanitization trimmed.
    expect(retracts[0]).toMatchObject({ type: 'retract', dropTextChars: 4 })
    const notices = events.filter((e) => e.type === 'notice')
    expect(notices[0]).toMatchObject({ message: expect.stringContaining('第 1/5 次重试') })
    // 失败那次的 token 已经推给客户端，靠 retract 撤回；最终一轮接在后面。
    const body = events
      .filter((e): e is Extract<AgentStreamEvent, { type: 'token' }> => e.type === 'token')
      .map((e) => e.text)
      .join('')
    expect(body.endsWith('最终答案')).toBe(true)
  })

  it('工具调用参数未收全：整轮丢弃并让模型重发', async () => {
    let attempts = 0
    class CutToolLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        attempts += 1
        if (attempts === 1) {
          yield {
            type: 'tool_call',
            tool: 'misc::echo',
            args: { text: 'never' },
            callId: 'c1',
          }
          yield finish('message_stop', 'incomplete_tool_call')
          return
        }
        yield text('重发完成')
        yield finish('message_stop', 'end_turn')
      }
    }
    const runner = new AgentRunner(new CutToolLlm())
    const events: AgentStreamEvent[] = []
    for await (const e of runner.run({ input: 'hi', signal: new AbortController().signal })) {
      events.push(e)
    }

    // The round was replayed instead of failing the run.
    expect(attempts).toBe(2)
    // The complete call that preceded the cut is dropped with the round.
    expect(events.filter((e) => e.type === 'tool_call')).toEqual([])
    const notices = events.filter((e) => e.type === 'notice')
    expect(notices[0]).toMatchObject({ message: expect.stringContaining('已整轮丢弃') })
    expect(events.at(-1)).toMatchObject({ type: 'done' })
  })

  it('401 不重试，直接 error', async () => {
    let attempts = 0
    class UnauthorizedLlm implements LlmProvider {
      async *stream(): AsyncIterable<LlmStreamItem> {
        attempts += 1
        if (attempts > 0) {
          throw new Error('LLM request failed: 401 Unauthorized (https://api.example)')
        }
        yield text('unreachable')
      }
    }
    const runner = new AgentRunner(new UnauthorizedLlm())
    const events: AgentStreamEvent[] = []
    for await (const e of runner.run({
      input: 'hi',
      signal: new AbortController().signal,
      llmRetry: { wait: async () => {} },
    })) {
      events.push(e)
    }
    expect(attempts).toBe(1)
    expect(events.at(-1)).toMatchObject({ type: 'error' })
  })
})

describe('轮数上限处的收尾', () => {
  it('工具先摘掉再问一轮，把工作变成答复而不是空结果', async () => {
    const seen: Array<{ tools: number; users: string[] }> = []
    class CapLlm implements LlmProvider {
      async *stream(
        messages: LlmMessage[],
        _signal: AbortSignal,
        tools?: OpenAiTool[],
      ): AsyncIterable<LlmStreamItem> {
        seen.push({
          tools: tools?.length ?? 0,
          users: messages.filter((m) => m.role === 'user').map((m) => String(m.content)),
        })
        if (tools && tools.length > 0) {
          yield { type: 'tool_call', tool: 'noop', args: {}, callId: `c${seen.length}` }
          yield finish('message_stop', 'tool_use')
          return
        }
        yield { type: 'text', text: '收尾结论：已查清原因。' }
        yield finish('message_stop', 'end_turn')
      }
    }
    const runner = new AgentRunner(new CapLlm(), {
      call: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    } as never)
    const events: AgentStreamEvent[] = []
    for await (const e of runner.run({
      input: 'hi',
      signal: new AbortController().signal,
      tools: [{ type: 'function', function: { name: 'noop', parameters: { type: 'object' } } }],
      maxRounds: 3,
    })) {
      events.push(e)
    }

    // 3 轮工具 + 1 轮收尾（工具广告为空）。
    expect(seen.map((s) => s.tools)).toEqual([1, 1, 1, 0])
    // 上限前两轮提醒，到上限换成收尾指令。
    expect(seen[1]!.users.some((u) => u.includes('只剩 2 轮'))).toBe(true)
    expect(seen[3]!.users.some((u) => u.includes('工具已关闭'))).toBe(true)
    const text = events
      .filter((e): e is Extract<AgentStreamEvent, { type: 'token' }> => e.type === 'token')
      .map((e) => e.text)
      .join('')
    expect(text).toContain('收尾结论')
    expect(events.some((e) => e.type === 'notice' && e.message.includes('最大模型轮数'))).toBe(true)
  })
})
