// The orchestration layer of cmd::subagent: batching and the shape of each
// result. The child run itself is the host's `nested` primitive, so a stub is
// enough here — what matters is that its diagnostics reach the parent intact.
import { describe, expect, it } from 'vitest'
import type { BundledNested, BundledNestedInput } from '../../plugin/bundled.js'
import type { ToolContext } from '../../agent/types.js'
import { subagentDefinition, subagentHandler } from './tool.js'

const ctx = { requestId: 'req', signal: new AbortController().signal } as ToolContext

function bodyOf(res: Awaited<ReturnType<ReturnType<typeof subagentHandler>>>): {
  results: Array<Record<string, unknown>>
} {
  const first = res.content[0]!
  return JSON.parse(first.type === 'text' ? first.text : JSON.stringify(first.json))
}

describe('cmd::subagent handler', () => {
  it('passes the empty-response diagnostics through untouched', async () => {
    const nested: BundledNested = async () => ({
      ok: true,
      text: '(empty response: 3 tool call(s); 达到轮数上限)',
      empty: true,
      toolCalls: 3,
    })
    const res = await subagentHandler(nested)({ task: { prompt: 'x' } }, ctx)
    const body = bodyOf(res)
    expect(body.results[0]).toMatchObject({
      ok: true,
      empty: true,
      toolCalls: 3,
      text: expect.stringContaining('3 tool call(s)'),
    })
  })

  it('does not add empty/toolCalls to a normal answer', async () => {
    const nested: BundledNested = async () => ({ ok: true, text: 'done', toolCalls: 1 })
    const res = await subagentHandler(nested)({ task: { prompt: 'x' } }, ctx)
    const body = bodyOf(res)
    expect(body.results[0]).toMatchObject({ ok: true, text: 'done', toolCalls: 1 })
    expect(body.results[0]!.empty).toBeUndefined()
  })
})

describe('cmd::subagent round budget', () => {
  it('no longer advertises maxRounds: the platform limit is the only cap', () => {
    const schema = subagentDefinition().inputSchema as unknown as {
      properties: {
        task: { properties: Record<string, unknown> }
        tasks: { items: { properties: Record<string, unknown> } }
      }
    }
    expect(schema.properties.task.properties.maxRounds).toBeUndefined()
    expect(schema.properties.tasks.items.properties.maxRounds).toBeUndefined()
    expect(subagentDefinition().description).toContain('100 轮')
  })

  it('does not forward a maxRounds the model still writes by habit', async () => {
    const seen: BundledNestedInput[] = []
    const nested: BundledNested = async (input) => {
      seen.push(input)
      return { ok: true, text: 'done' }
    }
    await subagentHandler(nested)({ task: { prompt: 'x', maxRounds: 20 } }, ctx)
    expect(seen[0]?.maxRounds).toBeUndefined()
  })
})
