/**
 * Compaction has to WORK and has to be VISIBLE.
 *
 * The helpers were unit-tested from the start; what nobody had checked is the
 * thing that matters — that a real turn compacts when the context passes the cap,
 * that a second compaction makes PROGRESS instead of re-marking the same three
 * messages, and that the user is told it happened. A context that quietly drops
 * tool results behind the user's back is its own kind of lie; one that never drops
 * anything just dies at the provider.
 */
import { describe, expect, it } from 'vitest'
import { COMPACTED, compact, tokenCount } from './context.js'
import { runAgent } from './runner.js'
import { createEchoLlm } from './echo-llm.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import { ToolExecutor } from './tool-executor.js'
import type { LlmMessage } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'

const big = (n: number) => `output line ${n} `.repeat(40)

const toolMsg = (i: number, body = big(i)): LlmMessage => ({
  role: 'tool',
  tool_call_id: `t${i}`,
  content: body,
})

describe('compaction makes progress', () => {
  it('compacts the oldest bodies first', () => {
    const msgs = [toolMsg(1), toolMsg(2), toolMsg(3), toolMsg(4)]
    const out = compact(msgs, 2)
    expect(out[0]?.content).toBe(COMPACTED)
    expect(out[1]?.content).toBe(COMPACTED)
    expect(out[2]?.content).not.toBe(COMPACTED)
  })

  it('keeps going on the NEXT call instead of re-marking the same ones', () => {
    // The defect: `compact` took "the first N tool messages" every time, so a
    // second call marked the same three as already marked — no tokens freed, and
    // the threshold stayed exceeded for the rest of the run.
    const msgs = [toolMsg(1), toolMsg(2), toolMsg(3), toolMsg(4), toolMsg(5), toolMsg(6)]
    const once = compact(msgs, 3)
    const twice = compact(once, 3)
    expect(twice.filter((m) => m.content === COMPACTED)).toHaveLength(6)
  })

  it('actually frees tokens', () => {
    const msgs = [toolMsg(1), toolMsg(2), toolMsg(3)]
    const before = tokenCount(msgs)
    expect(tokenCount(compact(msgs, 3))).toBeLessThan(before / 2)
  })

  it('leaves the conversation skeleton alone', () => {
    // The role markers and the user turns anchor the transcript; dropping a tool
    // message entirely would break the call/result pairing the wire format needs.
    const msgs: LlmMessage[] = [
      { role: 'user', content: 'do it' },
      toolMsg(1),
      { role: 'assistant', content: 'done' },
    ]
    const out = compact(msgs, 3)
    expect(out.map((m) => m.role)).toEqual(['user', 'tool', 'assistant'])
    expect(out[0]?.content).toBe('do it')
  })
})

describe('a run compacts when the context passes the cap, and says so', () => {
  /** The echo double calls `misc::echo`; make its result large enough to blow the cap. */
  function deps(cap: number) {
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        description: 'echo',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      },
      async () => ({ content: [{ type: 'text', text: big(1) + big(2) }] }),
    )
    const surface = new RunToolSurface(registry)
    return {
      llm: createEchoLlm(),
      executor: new ToolExecutor(registry, surface),
      workspaceRoot: process.cwd(),
      systemPrompt: undefined,
      contextTokens: cap,
    }
  }

  async function collect(cap: number) {
    const events: AgentEvent[] = []
    for await (const e of runAgent(
      {
        prompt: 'hello',
        signal: new AbortController().signal,
        messages: [],
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'no',
      },
      deps(cap),
    ))
      events.push(e)
    return events
  }

  it('reports what it dropped, and how much smaller the context got', async () => {
    // A cap of a few hundred tokens: the tool result alone passes it.
    const events = await collect(200)
    const meta = events
      .filter((e) => e.type === 'block' && e.block.kind === 'meta')
      .map((e) => (e.type === 'block' && e.block.kind === 'meta' ? e.block.text : ''))
      .find((t) => /已压缩/.test(t))
    expect(meta, 'nothing told the user the context was compacted').toBeDefined()
    expect(meta).toMatch(/\d/) // how many
    expect(meta).toMatch(/token/i) // and the before → after
  })

  it('emits the compact notice once per run, not once per LLM round', async () => {
    // Stub: thinking+tool then final text → two llmTurns. Both can compact when
    // the cap is tiny; the stream must still carry a single 已压缩 tip.
    const events = await collect(200)
    const tips = events.filter(
      (e) => e.type === 'block' && e.block.kind === 'meta' && /已压缩/.test(e.block.text),
    )
    expect(tips).toHaveLength(1)
  })

  it('leaves the reported context smaller than it was', async () => {
    const events = await collect(200)
    const used = events
      .filter((e) => e.type === 'metrics' && e.metrics.ctxUsed !== undefined)
      .map((e) => (e.type === 'metrics' ? (e.metrics.ctxUsed ?? 0) : 0))
    expect(used.length).toBeGreaterThan(1)
    expect(Math.min(...used)).toBeLessThan(Math.max(...used))
  })

  it('does not compact when the context is comfortably under the cap', async () => {
    const events = await collect(128_000)
    const meta = events.some(
      (e) => e.type === 'block' && e.block.kind === 'meta' && /已压缩/.test(e.block.text),
    )
    expect(meta).toBe(false)
  })

  it('does NOT compact when the automatic pass is switched off', async () => {
    // `/config` offers "auto-compact"; off means the automatic pass is skipped and
    // the context is whatever it is — while `/compact` on demand still works.
    const events: AgentEvent[] = []
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        description: 'echo',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      },
      async () => ({ content: [{ type: 'text', text: big(1) + big(2) }] }),
    )
    const surface = new RunToolSurface(registry)
    const messages = [{ role: 'user' as const, content: 'earlier' }]
    for await (const e of runAgent(
      {
        prompt: 'next',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'no',
      },
      {
        llm: createEchoLlm(),
        executor: new ToolExecutor(registry, surface),
        workspaceRoot: process.cwd(),
        systemPrompt: undefined,
        contextTokens: 200, // absurdly small: the automatic pass would fire
        autoCompact: false,
      },
    ))
      events.push(e)

    const compacted = events.some(
      (e) => e.type === 'block' && e.block.kind === 'meta' && /已压缩/.test(e.block.text),
    )
    expect(compacted).toBe(false)
  }, 20_000)

  it('keeps compacting until the context is back under the cap', async () => {
    // One `compact` call drops a few bodies; when the context is far past the cap
    // that is not enough. The loop converges on what is left to drop.
    const events: AgentEvent[] = []
    const registry = new ToolRegistry()
    // Six big results in one turn: the stub calls the tool once, so the history is
    // primed directly with what the loop has to work through.
    registry.register(
      {
        name: 'misc::echo',
        description: 'echo',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      },
      async () => ({ content: [{ type: 'text', text: 'small' }] }),
    )
    const surface = new RunToolSurface(registry)
    const messages = [
      { role: 'user' as const, content: 'earlier' },
      ...[1, 2, 3, 4, 5, 6].map((i) => ({
        role: 'tool' as const,
        tool_call_id: `t${i}`,
        content: `body ${i} `.repeat(200),
      })),
    ]
    // Window chosen so usage sits between the 85% soft trigger and the 90% hard
    // limit: above 90% the synchronous summary pass (which folds whole messages)
    // runs first and this tool-trim path never sees the bodies.
    const cap = 2_450
    for await (const e of runAgent(
      {
        prompt: 'next',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'no',
      },
      {
        llm: createEchoLlm(),
        executor: new ToolExecutor(registry, surface),
        workspaceRoot: process.cwd(),
        systemPrompt: undefined,
        contextTokens: cap,
      },
    ))
      events.push(e)

    // What the wire was actually handed, after compaction.
    const after = tokenCount(messages)
    expect(after).toBeLessThanOrEqual(cap + tokenCount([{ role: 'user', content: 'next' }]) + 50)
    const compacted = messages.filter((m) => m.content === COMPACTED).length
    expect(compacted).toBeGreaterThan(1) // one body alone would leave it over the target
  })
})
