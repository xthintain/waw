import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../../tool-registry.js'
import { TOOL_CONFIRM_REQUIRED } from '../../approval.js'
import type { ToolContext } from '../../types.js'
import type { HostRestartPort } from '../../desktop-ports/types.js'
import { HOST_RESTART_CONFIRM_PROMPT, HOST_RESTART_TOOL, registerDesktopHostTools } from './host.js'

function setup(port: HostRestartPort) {
  const registry = new ToolRegistry()
  registerDesktopHostTools(registry, port)
  const handler = registry.get(HOST_RESTART_TOOL)?.handler
  if (!handler) throw new Error('tool not registered')
  return handler
}

const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({
  requestId: 'r1',
  signal: new AbortController().signal,
  workspaceRoot: process.cwd(),
  sessionId: 's1',
  ...over,
})

const payloadOf = (result: { content: Array<{ type: string; text?: string }> }): unknown =>
  JSON.parse(result.content[0]?.text ?? '{}')

describe('host::restart', () => {
  it('refuses without a conversation to wake', async () => {
    const restart = vi.fn()
    const handler = setup({ restart })
    const out = await handler({}, { ...ctx(), sessionId: undefined })
    expect(out.isError).toBe(true)
    expect(restart).not.toHaveBeenCalled()
    const first = out.content[0]
    expect(first?.type === 'text' ? first.text : '').toContain('没有会话')
  })

  it('asks for confirmation before touching the port', async () => {
    const restart = vi.fn()
    const handler = setup({ restart })
    const out = await handler({ reason: 'reload' }, ctx())
    expect(restart).not.toHaveBeenCalled()
    expect(out.isError).toBeUndefined()
    expect(payloadOf(out)).toMatchObject({
      [TOOL_CONFIRM_REQUIRED]: true,
      tool: HOST_RESTART_TOOL,
      prompt: HOST_RESTART_CONFIRM_PROMPT,
    })
  })

  it('does not treat a blacklist override as the confirmation', async () => {
    const restart = vi.fn()
    const handler = setup({ restart })
    const out = await handler({}, ctx({ bypassToolBlacklist: true }))
    expect(restart).not.toHaveBeenCalled()
    expect(payloadOf(out)).toMatchObject({ [TOOL_CONFIRM_REQUIRED]: true })
  })

  it('hands the conversation and reason to the port once confirmed', async () => {
    const restart = vi.fn(async () => ({ ok: false as const, reason: '还有 1 个会话正在运行' }))
    const handler = setup({ restart })
    const out = await handler({ reason: '  reload plugins  ' }, ctx({ confirmApproved: true }))
    expect(restart).toHaveBeenCalledWith({
      sessionId: 's1',
      requestId: 'r1',
      reason: 'reload plugins',
    })
    expect(out.isError).toBe(true)
    const first = out.content[0]
    expect(first?.type === 'text' ? first.text : '').toBe('还有 1 个会话正在运行')
  })

  it('omits an empty reason instead of storing whitespace', async () => {
    const restart = vi.fn(async () => ({ ok: false as const, reason: 'refused' }))
    const handler = setup({ restart })
    await handler({ reason: '   ' }, ctx({ confirmApproved: true }))
    expect(restart).toHaveBeenCalledWith({ sessionId: 's1', requestId: 'r1' })
  })
})
