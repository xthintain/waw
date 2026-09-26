// agent/tool-executor.ts — route a tool call to the right catalogue + race with abort.
import { createChain } from '../core/chain.js'
import type { Chain } from '../core/chain.js'
import type { CallToolResult, ToolContext } from './types.js'
import type { ToolRegistry } from './tool-registry.js'
import type { RunToolSurface } from './tool-surface.js'

/** One tool call, as a pipeline stage sees it. */
export interface ToolCall {
  name: string
  args: Record<string, unknown>
  ctx: ToolContext
}

/**
 * The tool-call pipeline.
 *
 * `Promise` in the output slot rather than a plain result, because a tool call is
 * asynchronous and a stage that wants the answer before deciding what to do with
 * it has to await it. A stage then reads as ordinary middleware:
 *
 *     (call, next) => next(call).then((r) => redact(r))
 *
 * The chain itself stays synchronous — `run` returns the promise the terminal
 * produced — so nothing in `core/chain.ts` had to learn about async.
 */
export type ToolCallChain = Chain<ToolCall, Promise<CallToolResult>>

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
 * Route a call to one of two catalogues, through the `toolCall` pipeline.
 *
 * Built-ins live in the registry and are always callable. External tools live in
 * the plugin hub and are callable only after `tool::load`. The order matters:
 * `disabled` is checked first so a disabled external tool never starts a process,
 * and the built-in registry is consulted before the hub so the ecosystem is never
 * in the path of a built-in call — a broken plugin cannot break `shell::exec`.
 *
 * ROUTING IS THE CHAIN'S TERMINAL, and that is what makes the pipeline an
 * extension point rather than a second router. With no stage inserted the chain
 * is the identity (see `createChain`), so `call` is EXACTLY `route` — "no
 * plugins" and "the old code" are the same execution path, not two that have to
 * be kept in step. A stage inserted by a plugin wraps this function and may
 * rewrite the arguments on the way in, rewrite the result on the way out, or
 * decline to call it at all.
 *
 * The pipeline is the piece a plugin ecosystem needs to be WHOLE: `itemToBlock`
 * lets a plugin see what the model SAID, but until this existed nothing could see
 * or shape what the model DID. Redaction, argument repair, caching, and audit all
 * live here, and none of them can be written by a plugin without it.
 */
export class ToolExecutor {
  /** The pipeline `call` runs through. Exposed so the host can hand it to plugins. */
  readonly toolCall: ToolCallChain

  constructor(
    private readonly registry: ToolRegistry,
    private readonly surface: RunToolSurface,
    private readonly extern?: ExternToolGate,
  ) {
    this.toolCall = createChain<ToolCall, Promise<CallToolResult>>((call) => this.route(call))
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    try {
      return await this.toolCall.run({ name, args, ctx })
    } catch (err) {
      // A STAGE that throws is the pipeline's failure, not the tool's — the tool
      // may never have run. Returning a result rather than rejecting keeps the
      // turn alive, and naming the pipeline keeps the model from concluding the
      // tool itself is broken and giving up on a call that would have worked.
      const reason = err instanceof Error ? err.message : String(err)
      return {
        content: [{ type: 'text', text: `tool call pipeline failed: ${reason}` }],
        isError: true,
      }
    }
  }

  /** The routing the chain ends in. Unchanged from before the chain existed. */
  private async route(call: ToolCall): Promise<CallToolResult> {
    const { name, args, ctx } = call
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
