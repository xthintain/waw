import type { NodeExecutor } from './exec-types'

export const executeToolNode: NodeExecutor = async (inputs, ctx) => {
  const name = String(inputs.name ?? '').trim()
  if (!name) throw new Error('Tool node: name required')
  if (ctx.network === 'deny' && (name === 'http_fetch' || name === 'browser_use')) {
    throw new Error(`Tool node: network denied for ${name}`)
  }
  const args =
    inputs.args && typeof inputs.args === 'object' && !Array.isArray(inputs.args)
      ? (inputs.args as Record<string, unknown>)
      : {}
  const result = await ctx.toolExecutor.call(name, args, {
    requestId: ctx.runId,
    signal: ctx.signal,
    sandboxRoot: ctx.sandboxRoot,
    cgroupPath: ctx.cgroupPath,
    systemdSlice: ctx.systemdSlice,
    userId: ctx.userId,
    sessionId: ctx.sessionId,
  })
  const text = result.content
    .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
    .map((c) => c.text)
    .join('\n')
  if (result.isError) throw new Error(text || `tool ${name} failed`)
  return [text, result]
}
