import { defineNode } from '../kind'

export const Tool = defineNode({
  def: {
    class_type: 'Tool',
    display_name: 'Tool Call',
    category: 'agent',
    description: '单次调用已注册工具（shell_exec、http_fetch 等）。',
    search_aliases: ['function', 'mcp'],
    input_types: {
      required: {
        name: ['STRING', { tooltip: '工具名，如 shell_exec' }],
      },
      optional: {
        args: ['JSON', { default: {} }],
      },
    },
    return_types: ['STRING', 'TOOL_RESULT'],
    return_names: ['text', 'result'],
  },
  execute: async (inputs, ctx) => {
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
  },
})
