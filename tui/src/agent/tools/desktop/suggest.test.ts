/**
 * `ui::suggest` is a NON-blocking close: it must return immediately with the
 * options handed to the service, refuse a one-option "choice", and put the
 * conversation id on the write so the chips land in the right session.
 */
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import type { ToolContext } from '../../types.js'
import type { SuggestService } from '../../../suggest/service.js'
import { registerDesktopSuggestTools, SUGGEST_TOOL } from './suggest.js'

const ctx: ToolContext = {
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: '/tmp',
  sessionId: 's1',
}

type ShowInput = { prompt?: string; options: unknown }

function harness(
  reply: Awaited<ReturnType<SuggestService['show']>> = {
    ok: true,
    suggestion: {
      sessionId: 's1',
      options: [
        { value: '发布', label: '发布' },
        { value: '不发布', label: '不发布' },
      ],
      updatedAt: 1,
    },
  },
) {
  const calls: Array<{ sessionId?: string; input: ShowInput }> = []
  const cleared: string[] = []
  const service: SuggestService = {
    show: async (sessionId, input) => {
      calls.push({ sessionId, input })
      return reply
    },
    clear: async (sessionId) => {
      cleared.push(sessionId ?? '')
    },
  }
  const registry = new ToolRegistry()
  registerDesktopSuggestTools(registry, service)
  const tool = registry.get(SUGGEST_TOOL)
  if (!tool) throw new Error('ui::suggest was not registered')
  return { tool, calls, cleared }
}

function json(result: { content: Array<{ type: string; text?: string }> }) {
  const first = result.content[0]
  return JSON.parse(first?.text ?? '{}') as Record<string, unknown>
}

describe('ui::suggest', () => {
  it('shows the normalized options and returns at once', async () => {
    const { tool, calls } = harness()
    const result = await tool.handler(
      {
        prompt: '发布吗？\\n\\n这会把 3 个提交推上去',
        options: [{ label: '发布', description: '推送 master' }, '不发布'],
      },
      ctx,
    )
    expect(result.isError).toBeFalsy()
    expect(json(result)).toMatchObject({ ok: true, shown: 2 })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.sessionId).toBe('s1')
    // The escaped newlines a model writes come back as real line breaks.
    expect(calls[0]?.input.prompt).toContain('\n\n')
    expect(calls[0]?.input.options).toEqual([
      { value: '发布', label: '发布', description: '推送 master' },
      { value: '不发布', label: '不发布' },
    ])
  })

  it('refuses a menu that is not a choice', async () => {
    const { tool, calls } = harness()
    const result = await tool.handler({ options: ['发布'] }, ctx)
    expect(result.isError).toBe(true)
    expect(json(result).error).toContain('at least')
    expect(calls).toHaveLength(0)
  })

  it('surfaces a write failure instead of pretending the chips exist', async () => {
    const { tool } = harness({ ok: false, error: 'disk full' })
    const result = await tool.handler({ options: ['a', 'b'] }, ctx)
    expect(result.isError).toBe(true)
    expect(json(result).error).toBe('disk full')
  })
})
