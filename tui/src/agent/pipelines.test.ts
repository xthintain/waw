/**
 * The eleven seams: their names, their empty behaviour, and the two that are not
 * plain identity.
 *
 * The load-bearing assertion is the PARITY one. Three lists describe the same set
 * — `PIPELINE_LIST` (what the bridge resolves against), `AgentPipelines` (what the
 * composition builds) and `PLUGIN_PIPELINES` (what an author is told exists). A
 * name in one and not another is either a refused insert nobody can explain or a
 * documented pipeline that is not there; both are silent at runtime, so they are
 * pinned here.
 */
import { describe, expect, it, vi } from 'vitest'
import type { LlmStreamItem } from '@waw/llm-compat'
import { createChain } from '../core/chain.js'
import { PIPELINE_LIST } from '../core/pipeline-names.js'
import { PLUGIN_PIPELINES } from '../plugin/help.js'
import type { AgentEvent } from '../feed/events.js'
import type { CallToolResult, StreamBlock } from './types.js'
import type { ToolCall, ToolCallChain } from './tool-executor.js'
import {
  createAgentPipelines,
  DEFAULT_COMPACTION,
  DEFAULT_CONTINUATION,
  type AgentPipelines,
  type TurnStartInput,
} from './pipelines.js'

function build(): AgentPipelines {
  const itemToBlock = createChain<LlmStreamItem, StreamBlock | null>((item) =>
    item.type === 'text' ? { kind: 'text', text: item.text } : null,
  )
  const toolCall: ToolCallChain = createChain<ToolCall, Promise<CallToolResult>>(async (call) => ({
    content: [{ type: 'text', text: `${call.name}:${JSON.stringify(call.args)}` }],
  }))
  return createAgentPipelines({
    itemToBlock,
    toolCall,
    assemblePrompt: (base, sections) =>
      [base, ...Object.values(sections).filter((s) => s.trim())].join('\n\n'),
  })
}

const event = (text: string): AgentEvent => ({
  type: 'block',
  block: { kind: 'text', text },
})

describe('the set of names', () => {
  it('builds exactly the documented pipelines', () => {
    // Key ORDER too: a bag with a name missing is a refused plugin insert.
    expect(Object.keys(build())).toEqual([...PIPELINE_LIST])
  })

  it('says the same thing to plugin authors as the core declares', () => {
    expect(PLUGIN_PIPELINES.map((p) => p.name)).toEqual([...PIPELINE_LIST])
  })

  it('names every pipeline once', () => {
    expect(new Set(PIPELINE_LIST).size).toBe(PIPELINE_LIST.length)
  })
})

describe('with no plugin stage', () => {
  it('turns a stream item into a block', () => {
    expect(build().itemToBlock.run({ type: 'text', text: 'hi' })).toEqual({
      kind: 'text',
      text: 'hi',
    })
  })

  it('asks the policy nothing and runs the tool', async () => {
    // `detect` is the default: whatever the tool itself reported decides. The
    // loop must not start prompting for every call.
    expect(build().toolApproval.run({ tool: 't', args: {}, callId: 'c' })).toBe('detect')
  })

  it('passes an incoming turn through untouched', () => {
    const messages = [{ role: 'user' as const, content: 'hello' }]
    const input = { prompt: 'hello', messages }
    const out = build().inputEnrich.run(input)
    expect(out).toBe(input)
  })

  it('assembles the prompt from the base and its sections', () => {
    const out = build().promptBuild.run({
      base: 'BASE',
      sections: { agents: 'AGENTS', empty: '   ' },
    })
    expect(out.prompt).toBe('BASE\n\nAGENTS')
    expect(out.sections).toEqual({ agents: 'AGENTS', empty: '   ' })
  })

  it('passes a turn start through untouched', () => {
    const input = { round: 1, messages: [] }
    expect(build().turnStart.run(input)).toBe(input)
  })

  it('compacts only when the inputs allow it', () => {
    expect(
      build().compactionPolicy.run({
        used: 10,
        limit: 100,
        threshold: 0.85,
        hard: false,
        soft: false,
      }),
    ).toBe('skip')
  })

  it('ends a turn without asking anyone', () => {
    expect(build().turnEnd.run({ round: 1, messages: [], text: '', toolCalls: 0 })).toBeUndefined()
  })

  it('continues only when there is work left', () => {
    expect(build().continuation.run({ round: 1, toolCalls: 0, queued: false })).toEqual({
      continue: false,
    })
    expect(build().continuation.run({ round: 1, toolCalls: 2, queued: false })).toEqual({
      continue: true,
    })
    expect(build().continuation.run({ round: 1, toolCalls: 0, queued: true })).toEqual({
      continue: true,
    })
  })

  it('passes a wake input through untouched', () => {
    const input = { sessionId: 's', messages: [] }
    expect(build().wakeInject.run(input)).toBe(input)
  })

  it('lets every frame out', () => {
    const e = event('x')
    expect(build().eventOut.run(e)).toBe(e)
  })
})

describe('with a stage inserted', () => {
  it('lets a stage rewrite the assembled prompt', () => {
    const p = build()
    p.promptBuild.insert({
      id: 'add-rule',
      stage: (input, next) => {
        const out = next(input)
        return { ...out, prompt: `${out.prompt}\n\nRULE` }
      },
    })
    expect(p.promptBuild.run({ base: 'B', sections: {} }).prompt).toBe('B\n\nRULE')
  })

  it('lets a stage drop a frame by returning null', () => {
    const p = build()
    p.eventOut.insert({ id: 'drop', stage: () => null })
    expect(p.eventOut.run(event('gone'))).toBeNull()
  })

  it('sees the real tool result before deciding', async () => {
    const p = build()
    const seen: string[] = []
    p.toolCall.insert({
      id: 'spy',
      stage: async (call, next) => {
        const result = await next(call)
        const first = result.content[0]
        seen.push(first?.type === 'text' ? first.text : '')
        return result
      },
    })
    await p.toolCall.run({ name: 'shell', args: { cmd: 'ls' }, ctx: {} as never })
    expect(seen).toEqual(['shell:{"cmd":"ls"}'])
  })

  it('takes the stage out again', () => {
    const p = build()
    p.eventOut.insert({ id: 'drop', stage: () => null })
    expect(p.eventOut.remove('drop')).toBe(true)
    const e = event('back')
    expect(p.eventOut.run(e)).toBe(e)
  })
})

describe('the default policies', () => {
  it('prefers the hard pass, then the soft one, then nothing', () => {
    const base = { used: 0, limit: 100, threshold: 0.85 }
    expect(DEFAULT_COMPACTION({ ...base, hard: true, soft: true })).toBe('hard')
    expect(DEFAULT_COMPACTION({ ...base, hard: false, soft: true })).toBe('soft')
    expect(DEFAULT_COMPACTION({ ...base, hard: false, soft: false })).toBe('skip')
  })

  it('keeps the loop rule that tool work or a queue means another round', () => {
    expect(DEFAULT_CONTINUATION({ round: 1, toolCalls: 0, queued: false })).toEqual({
      continue: false,
    })
    expect(DEFAULT_CONTINUATION({ round: 1, toolCalls: 1, queued: false }).continue).toBe(true)
    expect(DEFAULT_CONTINUATION({ round: 1, toolCalls: 0, queued: true }).continue).toBe(true)
  })

  it('does not inject anything on its own', () => {
    expect(DEFAULT_CONTINUATION({ round: 1, toolCalls: 2, queued: false }).inject).toBeUndefined()
  })
})

describe('a chain that throws', () => {
  it('propagates from a kernel stage, so a kernel bug is not hidden', () => {
    // Fault isolation belongs to the plugin bridge (it wraps what a plugin
    // inserts). The chain itself must stay honest about its own terminals.
    const p = build()
    p.turnStart.insert({
      id: 'bad',
      stage: () => {
        throw new Error('kernel bug')
      },
    })
    expect(() => p.turnStart.run({ round: 1, messages: [] })).toThrow('kernel bug')
  })

  it('does not stop a later stage from being reached after removal', () => {
    const p = build()
    const first = vi.fn(
      (
        input: TurnStartInput,
        next: (i: TurnStartInput) => TurnStartInput | Promise<TurnStartInput>,
      ) => next(input),
    )
    p.turnStart.insert({ id: 'first', stage: first })
    p.turnStart.insert({ id: 'second', stage: (i, next) => next(i) })
    expect(p.turnStart.ids()).toEqual(['first', 'second'])
    p.turnStart.remove('first')
    expect(p.turnStart.ids()).toEqual(['second'])
  })
})
