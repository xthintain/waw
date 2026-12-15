import { describe, expect, it } from 'vitest'
import type { LlmMessage } from '@waw/llm-compat'
import type { AgentEvent } from '../feed/events.js'
import type { LlmProvider } from './llm.js'
import { runAgent, type RunnerDeps } from './runner.js'
import { ToolExecutor } from './tool-executor.js'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import type { TurnSnapshot } from './types.js'

async function collect(
  params: Parameters<typeof runAgent>[0],
  deps: RunnerDeps,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of runAgent(params, deps)) out.push(e)
  return out
}

describe('runAgent concurrent read-only tool batching', () => {
  it('runs consecutive read-only calls concurrently, respects serial barriers, and preserves message order', async () => {
    const registry = new ToolRegistry()
    let activeReads = 0
    let maxConcurrentReads = 0
    const timeline: string[] = []

    registry.upsert(
      {
        name: 'fs::read_file',
        description: 'read',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        readOnly: true,
      },
      async (args) => {
        const label = String(args.path)
        activeReads += 1
        maxConcurrentReads = Math.max(maxConcurrentReads, activeReads)
        timeline.push(`start:${label}`)
        // Give the sibling read time to start so overlap is deterministic.
        const delay = label === 'a.ts' ? 40 : 15
        await new Promise((r) => setTimeout(r, delay))
        timeline.push(`end:${label}`)
        activeReads -= 1
        return { content: [{ type: 'text', text: `content:${label}` }] }
      },
    )
    registry.upsert(
      {
        name: 'shell::exec',
        description: 'shell',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
      },
      async (args) => {
        const label = String(args.command)
        timeline.push(`start:${label}`)
        await new Promise((r) => setTimeout(r, 15))
        timeline.push(`end:${label}`)
        return { content: [{ type: 'text', text: `ran:${label}` }] }
      },
    )

    const surface = new RunToolSurface(registry)
    const executor = new ToolExecutor(registry, surface)

    let round = 0
    const llm: LlmProvider = {
      async *stream() {
        round += 1
        if (round === 1) {
          yield {
            type: 'tool_call',
            callId: 'c1',
            tool: 'fs::read_file',
            args: { path: 'a.ts', description: 'read a' },
          }
          yield {
            type: 'tool_call',
            callId: 'c2',
            tool: 'fs::read_file',
            args: { path: 'b.ts', description: 'read b' },
          }
          yield {
            type: 'tool_call',
            callId: 'c3',
            tool: 'shell::exec',
            args: { command: 'barrier', description: 'run barrier' },
          }
          yield {
            type: 'tool_call',
            callId: 'c4',
            tool: 'fs::read_file',
            args: { path: 'c.ts', description: 'read c' },
          }
          yield {
            type: 'tool_call',
            callId: 'c5',
            tool: 'fs::read_file',
            args: { path: 'd.ts', description: 'read d' },
          }
          yield { type: 'finish', end: 'done', rawReason: 'tool_calls' }
          return
        }
        yield { type: 'text', text: 'done' }
        yield { type: 'finish', end: 'done', rawReason: 'stop' }
      },
    }

    const messages: LlmMessage[] = []
    const checkpoints: TurnSnapshot[] = []
    const events = await collect(
      {
        prompt: 'read and run',
        signal: new AbortController().signal,
        messages,
        tools: () => [],
        workspaceRoot: process.cwd(),
        onHtl: async () => 'no',
        onProgress: (snap) => checkpoints.push(snap),
      },
      { llm, executor, workspaceRoot: process.cwd(), contextTokens: 128_000 },
    )

    // Both read batches ran concurrently (overlap >= 2).
    expect(maxConcurrentReads).toBe(2)

    // Barrier ordering: a.ts & b.ts BOTH finished before barrier started, and
    // barrier finished before c.ts / d.ts started.
    const barrierStart = timeline.indexOf('start:barrier')
    const barrierEnd = timeline.indexOf('end:barrier')
    expect(timeline.indexOf('end:a.ts')).toBeLessThan(barrierStart)
    expect(timeline.indexOf('end:b.ts')).toBeLessThan(barrierStart)
    expect(barrierEnd).toBeLessThan(timeline.indexOf('start:c.ts'))
    expect(barrierEnd).toBeLessThan(timeline.indexOf('start:d.ts'))

    // Tool result messages stay strictly in original callId order.
    const toolMsgs = messages.filter(
      (m): m is Extract<LlmMessage, { role: 'tool' }> => m.role === 'tool',
    )
    expect(toolMsgs.map((m) => [m.tool_call_id, m.content])).toEqual([
      ['c1', 'content:a.ts'],
      ['c2', 'content:b.ts'],
      ['c3', 'ran:barrier'],
      ['c4', 'content:c.ts'],
      ['c5', 'content:d.ts'],
    ])

    // Both parallel calls in batch 1 emitted their `run` blocks before either `done`.
    const toolBlocks = events
      .filter((e): e is Extract<AgentEvent, { type: 'block' }> => e.type === 'block')
      .map((e) => e.block)
      .filter((b) => b.kind === 'tool')
    expect(toolBlocks.slice(0, 4).map((b) => `${b.note}:${b.status}`)).toEqual([
      'a.ts:run',
      'b.ts:run',
      'a.ts:done',
      'b.ts:done',
    ])

    // Checkpoints were batched instead of writing 5 separate times during the burst.
    expect(checkpoints.length).toBeLessThanOrEqual(5)
  })
})
