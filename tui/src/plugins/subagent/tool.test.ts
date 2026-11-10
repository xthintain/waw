// The orchestration layer of cmd::subagent: batching and the shape of each
// result. The child run itself is the host's `nested` primitive, so a stub is
// enough here — what matters is that its diagnostics reach the parent intact.
import { describe, expect, it } from 'vitest'
import type { BundledNested } from '../../plugin/bundled.js'
import type { ToolContext } from '../../agent/types.js'
import { subagentHandler } from './tool.js'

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
