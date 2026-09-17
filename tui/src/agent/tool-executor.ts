// agent/tool-executor.ts — route a tool call to the right catalogue + race with abort.
import type { CallToolResult, ToolContext } from './types.js'
import type { ToolRegistry } from './tool-registry.js'
import type { RunToolSurface } from './tool-surface.js'

/**
 * The slice of the plugin hub this executor uses. Structural, so the executor
 * depends on the hub's SHAPE rather than its module — which keeps the built-in
 * side from importing the plugin ecosystem, and lets a built-in-only session
 * pass nothing at all.
 */
export interface ExternToolGate {
  /** Has this external tool been admitted to the run (`tool::load`)? */
  isLoaded(name: string): boolean
  /** Run one admitted external tool. */
  call(name: string, args: Record<string, unknown>): Promise<CallToolResult>
}

/**
 * Route a call to one of two catalogues.
 *
 * Built-ins live in the registry and are always callable. External tools live in
 * the plugin hub and are callable only after `tool::load`. The order matters:
 * `disabled` is checked first so a disabled external tool never starts a process,
 * and the built-in registry is consulted before the hub so the ecosystem is never
 * in the path of a built-in call — a broken plugin cannot break `shell::exec`.
 */
export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly surface: RunToolSurface,
    private readonly extern?: ExternToolGate,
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
    if (tool) {
      try {
        return await raceWithAbort(tool.handler(args, ctx), ctx.signal, () => ({
          content: [{ type: 'text', text: `${name} aborted` }],
          isError: true,
        }))
      } catch (err) {
        // A handler that THROWS is this tool's failure, not the run's. Reporting it
        // as a result keeps the turn alive, names the tool, and hands the model the
        // reason so it can try something else — the same contract the ecosystem's
        // failures come back through.
        return toolFailure(name, err)
      }
    }
    // Not a built-in: the plugin ecosystem's turn, if there is one.
    if (this.extern) return this.callExtern(name, args, ctx)
    return { content: [{ type: 'text', text: `tool not registered: ${name}` }], isError: true }
  }

  /**
   * An external tool. A name the hub has not admitted is refused with the reason,
   * because the model's next move differs: "not loaded" means run `tool::load`,
   * while a typo means search again.
   */
  private async callExtern(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    if (!this.extern!.isLoaded(name)) {
      return {
        content: [
          {
            type: 'text',
            text: `external tool not loaded: ${name} — call tool::load first (tool::search to find it)`,
          },
        ],
        isError: true,
      }
    }
    return raceWithAbort(
      this.extern!.call(name, args).catch((err: unknown) => ({
        content: [
          {
            type: 'text' as const,
            text: `external tool failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      })),
      ctx.signal,
      () => ({ content: [{ type: 'text', text: `${name} aborted` }], isError: true }),
    )
  }
}

/**
 * One tool's failure, as a result.
 *
 * Shaped exactly like the failures the plugin hub returns, so the runner and the
 * UI treat every catalogue the same way: a tool row with status `err` carrying
 * the reason.
 */
function toolFailure(name: string, err: unknown): CallToolResult {
  const reason = err instanceof Error ? err.message : String(err)
  return { content: [{ type: 'text', text: `${name} failed: ${reason}` }], isError: true }
}

/** Resolve the promise or a fallback when the signal aborts first. */
export function raceWithAbort<T>(
  p: Promise<T>,
  signal: AbortSignal,
  fallback: () => T,
): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback())
  return new Promise((resolve, reject) => {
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
      // REJECTED, not "aborted": resolving the fallback here is what silently
      // replaced every thrown tool error with `tool aborted`. Whoever called this
      // decides what a rejection means (the executor turns it into a tool error).
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}
