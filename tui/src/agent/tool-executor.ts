// agent/tool-executor.ts — route a tool call through the surface gate + race with abort.
import type { CallToolResult, ToolContext } from './types.js'
import type { ToolRegistry } from './tool-registry.js'
import type { RunToolSurface } from './tool-surface.js'

export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly surface: RunToolSurface,
  ) {}

  async call(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    if (this.surface.isDisabled(name)) {
      return { content: [{ type: 'text', text: `tool disabled: ${name}` }], isError: true }
    }
    const tool = this.registry.get(name)
    if (!tool) {
      return { content: [{ type: 'text', text: `tool not registered: ${name}` }], isError: true }
    }
    return raceWithAbort(tool.handler(args, ctx), ctx.signal, () => ({
      content: [{ type: 'text', text: 'tool aborted' }],
      isError: true,
    }))
  }
}

/** Resolve the promise or a fallback when the signal aborts first. */
export function raceWithAbort<T>(
  p: Promise<T>,
  signal: AbortSignal,
  fallback: () => T,
): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback())
  return new Promise((resolve) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      resolve(fallback())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve(fallback())
      },
    )
  })
}
