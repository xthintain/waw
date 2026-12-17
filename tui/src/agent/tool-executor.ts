// agent/tool-executor.ts — route a tool call to the right catalogue + race with abort.
import { createChain } from '../core/chain.js'
import type { Chain } from '../core/chain.js'
import { TOOL_APPROVAL_REQUIRED } from './approval.js'
import { statSync } from 'node:fs'
import { extractShellWriteFiles, extractWrittenPath } from '../plugins/hooks/engine.js'
import {
  countFileLines,
  countPatchLineDelta,
  displayPathFor,
  type FileEditLedger,
} from './file-edit-ledger.js'
import type { RemoteLineCount } from './remote/routing.js'
import { getRemoteWorkspace } from './session-workspace.js'
import { matchShellGlob } from './shell-policy.js'
import { getParallelBridge, isWriteTool } from './parallel-bridge.js'
import { resolvePathAgainstRoots } from './tools/resolve-path.js'
import { nearToolNames, resolveToolName, unknownToolText } from './tool-name-match.js'
import type { CallToolResult, ToolContext, ToolDefinition, ToolHandler } from './types.js'
import type { ToolRegistry } from './tool-registry.js'
import type { RunToolSurface } from './tool-surface.js'

const WRITE_PATH_TOOLS = new Set(['fs::write_file', 'write', 'create_file', 'fs::create_file'])
const PATCH_TOOLS = new Set(['cmd::apply_patch', 'fs::apply_patch'])

/**
 * Measures one file on a conversation's remote host.
 *
 * Injected by the composition root, the only place that knows which transport
 * (if any) is installed. `null` means this conversation cannot measure: its
 * edits are recorded as unknown, which is the truth, not "+0 -0".
 */
export type RemoteLineCounter = (
  sessionId: string | undefined,
  path: string,
  signal: AbortSignal,
) => Promise<RemoteLineCount | null>

/** One tool call, as a pipeline stage sees it. */
export interface ToolCall {
  name: string
  args: Record<string, unknown>
  ctx: ToolContext
  /**
   * The registry entry the name resolves to, attached before the chain runs.
   *
   * Stages act on the CALL, and a stage that decides by declaration (the remote
   * router's `scope`) cannot do so from a name alone: plugins may spell the same
   * tool `cmd-plan-x`, and a name set would go stale the moment a tool is added.
   */
  definition?: ToolDefinition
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
  /** Names the ecosystem could serve, loaded or not — for "did you mean". */
  listLoaded?(): Array<{ name: string }>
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

  /** Per-run file-edit ledger; set by the runner for the duration of one agent run. */
  private editLedger: FileEditLedger | null = null

  /** How to measure a file that lives on the conversation's remote host, if any. */
  private remoteLineCounter: RemoteLineCounter | null = null

  /** Handlers for tools THIS run injected (never in the shared registry). */
  private localTools: Map<string, ToolHandler> | null = null

  constructor(
    private readonly registry: ToolRegistry,
    private readonly surface: RunToolSurface,
    private readonly extern?: ExternToolGate,
    /** Names the user wrote. A match returns an approval marker instead of running. */
    private readonly toolBlacklist?: () => readonly string[],
  ) {
    this.toolCall = createChain<ToolCall, Promise<CallToolResult>>((call) => this.route(call))
  }

  /** Bind (or clear) the run-scoped edit ledger used for the end-of-turn file note. */
  setEditLedger(ledger: FileEditLedger | null): void {
    this.editLedger = ledger
  }

  /** Bind the remote measurement used for edits outside this machine. */
  setRemoteLineCounter(counter: RemoteLineCounter | null): void {
    this.remoteLineCounter = counter
  }

  /** Return the resolved built-in tool definition, if any. */
  definitionOf(name: string): ToolDefinition | undefined {
    const resolved = resolveToolName(
      name,
      this.registry.list().map((t) => t.name),
      (n) => this.registry.get(n),
    )
    return resolved ? this.registry.get(resolved.name)?.definition : undefined
  }

  /**
   * Start this executor's pipeline with ANOTHER executor's stages.
   *
   * A nested run (cmd::subagent, a workflow Agent node) builds its own executor
   * on purpose — a private edit ledger and a surface that cannot recurse. But the
   * stages plugins insert (remote routing, redaction, audit) describe the TOOL
   * CALL, not one executor; a nested run without them silently executed built-ins
   * locally while its workspace pointed at a remote root.
   *
   * A snapshot: the nested run is short-lived and keeps the set it started with.
   */
  inheritStagesFrom(source: ToolExecutor): void {
    for (const entry of source.toolCall.snapshot()) {
      if (this.toolCall.has(entry.id)) continue
      this.toolCall.insert(entry)
    }
  }

  /**
   * Bind handlers for the tools the surface advertises as LOCAL to this run.
   *
   * A nested run (a DynamicAgents child) may carry a tool the conversation never
   * sees. Its name resolves HERE, ahead of the registry, because the registry is
   * process-wide and putting the tool there is exactly the leak this avoids.
   */
  setLocalTools(handlers: Map<string, ToolHandler> | null): void {
    this.localTools = handlers
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    try {
      // Attached HERE so every stage sees the declaration, before any stage has
      // a chance to decline or rewrite the call.
      const resolved = resolveToolName(
        name,
        this.registry.list().map((t) => t.name),
        (n) => this.registry.get(n),
      )
      const definition = resolved ? this.registry.get(resolved.name)?.definition : undefined
      return await this.toolCall.run({ name, args, ctx, ...(definition ? { definition } : {}) })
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
    // A name the model wrote differently than the wire spelling still means the
    // tool it names — see `tool-name-match.ts` for the session that proved it.
    // Resolved BEFORE the gates: a rule the user wrote against `cmd::plan::x`
    // must apply to a call that spelled the same tool `cmd-plan-x`, or the
    // fallback would be a way around the blacklist.
    const resolved = resolveToolName(
      name,
      this.registry.list().map((t) => t.name),
      (n) => this.registry.get(n),
    )
    const runName = resolved?.name ?? name
    if (this.surface.isDisabled(runName)) {
      return { content: [{ type: 'text', text: `tool disabled: ${runName}` }], isError: true }
    }
    // A registered-but-on-demand tool is refused until this conversation has
    // loaded it. Without this check a guessed name would run, and the
    // search/load budget would be advisory rather than real.
    if (this.surface.isOnDemandUnloaded(runName)) {
      return {
        content: [
          {
            type: 'text',
            text: `tool not loaded: ${runName} — 这是按需内置工具；先 tool::search 找到它，再 tool::load 加载后调用。`,
          },
        ],
        isError: true,
      }
    }
    if (!ctx.bypassToolBlacklist) {
      const matchedRule = (this.toolBlacklist?.() ?? []).find((rule) =>
        matchShellGlob(rule, runName),
      )
      if (matchedRule) {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                [TOOL_APPROVAL_REQUIRED]: true,
                tool: runName,
                matchedRule,
              }),
            },
          ],
        }
      }
    }
    // A run-local tool is offered only by this run's surface, so it is resolved
    // before the shared registry — after the disabled / on-demand / blacklist
    // gates, which still apply to it.
    const local = this.localTools?.get(runName)
    if (local) {
      try {
        return await raceWithAbort(local(args, ctx), ctx.signal, (): CallToolResult => ({
          content: [{ type: 'text' as const, text: `${runName} aborted` }],
          isError: true,
        }))
      } catch (err) {
        return toolFailure(runName, err)
      }
    }
    // The parallel write gate: a child's claim is checked here, and the
    // per-file mutex is held for the duration of the call. A main run preempts
    // a child's claim instead of waiting. No bridge means no host — no-op.
    const gate = isWriteTool(runName)
      ? await getParallelBridge()?.beforeWrite(runName, args, ctx)
      : undefined
    if (gate?.error) {
      return { content: [{ type: 'text', text: gate.error }], isError: true }
    }
    try {
      const tool = resolved?.tool
      if (tool) {
        try {
          const beforeLines = await this.snapshotBeforeWrite(runName, args, ctx)
          const result = await raceWithAbort(
            tool.handler(args, ctx),
            ctx.signal,
            (): CallToolResult => ({
              content: [{ type: 'text' as const, text: `${runName} aborted` }],
              isError: true,
            }),
          )
          if (!result.isError) await this.recordResultEdits(result, runName, args, ctx, beforeLines)
          return result
        } catch (err) {
          // A handler that THROWS is this tool's failure, not the run's. Reporting it
          // as a result keeps the turn alive, names the tool, and hands the model the
          // reason so it can try something else — the same contract the ecosystem's
          // failures come back through.
          return toolFailure(runName, err)
        }
      }
      // Not a built-in: the plugin ecosystem's turn, if there is one.
      if (this.extern) {
        const beforeLines = await this.snapshotBeforeWrite(name, args, ctx)
        const result = await this.callExtern(name, args, ctx)
        if (!result.isError) await this.recordResultEdits(result, name, args, ctx, beforeLines)
        return result
      }
      return {
        content: [
          {
            type: 'text',
            text: unknownToolText(
              name,
              this.registry.list().map((t) => t.name),
            ),
          },
        ],
        isError: true,
      }
    } finally {
      gate?.release()
    }
  }

  /**
   * The files this call writes, as absolute paths.
   *
   * A shell command can write several (`cd sub && cat > a <<EOF … EOF; cat > b
   * <<EOF …`), and a relative target is relative to the directory the command
   * changed into, not to the workspace root.
   */
  private writeTargets(name: string, args: Record<string, unknown>, ctx: ToolContext): string[] {
    if (name === 'shell::exec' || name === 'shell::run_command') {
      return extractShellWriteFiles(String(args.command ?? args.cmd ?? ''), ctx.workspaceRoot)
    }
    if (!WRITE_PATH_TOOLS.has(name) && !PATCH_TOOLS.has(name)) return []
    const raw = extractWrittenPath(name, args, ctx.workspaceRoot)
    if (!raw) return []
    const resolved = resolvePathAgainstRoots(ctx.workspaceRoot, raw)
    return resolved.ok ? [resolved.path] : []
  }

  /** Line counts before a write, per target path. Empty when untracked. */
  private async snapshotBeforeWrite(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<Map<string, number>> {
    const before = new Map<string, number>()
    if (!this.editLedger) return before
    if (PATCH_TOOLS.has(name)) return before
    const targets = this.writeTargets(name, args, ctx)
    // A remote workspace's files are not on this machine: reading the same path
    // locally finds nothing and the delta would read as a brand-new file. The
    // transport measures them on the host; with none installed there is no
    // before-count, and the after-pass records the edit as unknown.
    if (getRemoteWorkspace(ctx.sessionId)) {
      if (!this.remoteLineCounter) return before
      await Promise.all(
        targets.map(async (path) => {
          before.set(path, await this.remoteLines(ctx, path))
        }),
      )
      return before
    }
    for (const path of targets) before.set(path, countFileLines(path))
    return before
  }

  /** A remote file's line count; 0 when it does not exist yet or cannot be read. */
  private async remoteLines(ctx: ToolContext, path: string): Promise<number> {
    const counter = this.remoteLineCounter
    if (!counter) return 0
    try {
      const measured = await counter(ctx.sessionId, path, ctx.signal)
      return measured && 'lines' in measured ? measured.lines : 0
    } catch {
      // A dead transport must not add a second error to a write that may still
      // have succeeded; the after-pass will call the row unknown.
      return 0
    }
  }

  /**
   * Record what the tool measured itself, when it did.
   *
   * The tool's own rows are authoritative for this call: they name every file
   * the patch touched (the name-based heuristic below sees one), and they need
   * no stat or remote round-trip. A tool that reports nothing keeps the
   * heuristic path unchanged.
   */
  private async recordResultEdits(
    result: CallToolResult,
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
    before: Map<string, number>,
  ): Promise<void> {
    const ledger = this.editLedger
    if (!ledger) return
    const edits = result.edits
    if (edits && edits.length > 0) {
      for (const edit of edits) {
        const display = displayPathFor(ctx.workspaceRoot, edit.path)
        if (edit.unknown) ledger.recordUnknown(display)
        else ledger.record(display, edit.added, edit.removed)
      }
      return
    }
    await this.recordEditAfterWrite(name, args, ctx, before)
  }

  private async recordEditAfterWrite(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
    before: Map<string, number>,
  ): Promise<void> {
    const ledger = this.editLedger
    if (!ledger) return
    if (PATCH_TOOLS.has(name)) {
      const patch = String(args.patch ?? args.diff ?? '')
      const raw = extractWrittenPath(name, args, ctx.workspaceRoot)
      if (!raw) return
      const { added, removed } = countPatchLineDelta(patch)
      ledger.record(displayPathFor(ctx.workspaceRoot, raw), added, removed)
      return
    }
    const targets = this.writeTargets(name, args, ctx)
    if (targets.length === 0) return
    // The write happened on the remote host. Measure it there, or say unknown —
    // never read the same path locally and report "+0 -0".
    if (getRemoteWorkspace(ctx.sessionId)) {
      await Promise.all(
        targets.map((path) => this.recordRemoteEdit(ledger, name, args, ctx, path, before)),
      )
      return
    }
    for (const path of targets) {
      const display = displayPathFor(ctx.workspaceRoot, path)
      // The command claimed a redirect but the file is not where the command's
      // `cd` says it should be (a variable directory, an output path this
      // parser cannot see): say the delta is unknown instead of claiming zero.
      let stat
      try {
        stat = statSync(path)
      } catch {
        ledger.recordUnknown(display)
        continue
      }
      // Only regular files are edits. A directory, FIFO or device (e.g. a
      // redirect the target parser could not recognise) is not one, and
      // recording it produced a "+0 -0" row for a read-only command.
      if (!stat.isFile()) continue
      // write_file: prefer the content argument's own line count.
      if (WRITE_PATH_TOOLS.has(name) && typeof args.content === 'string') {
        const content = args.content
        const afterFromArg = content.length === 0 ? 0 : content.split(/\r?\n/).length
        ledger.recordLineRewrite(display, before.get(path) ?? 0, afterFromArg)
        continue
      }
      ledger.recordLineRewrite(display, before.get(path) ?? 0, countFileLines(path))
    }
  }

  /**
   * One remote write target, after the tool ran.
   *
   * The rules mirror the local (stat-based) pass above, because the display
   * must not depend on which host the same edit happened on.
   */
  private async recordRemoteEdit(
    ledger: FileEditLedger,
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
    path: string,
    before: Map<string, number>,
  ): Promise<void> {
    const display = displayPathFor(ctx.workspaceRoot, path)
    // write_file carries the new content, so only the before-count needs the
    // host. Guarded by `before.has` — without a transport there was no
    // before-count, and using 0 would show the whole file as added.
    if (WRITE_PATH_TOOLS.has(name) && typeof args.content === 'string' && before.has(path)) {
      const content = args.content
      const after = content.length === 0 ? 0 : content.split(/\r?\n/).length
      ledger.recordLineRewrite(display, before.get(path) ?? 0, after)
      return
    }
    const counter = this.remoteLineCounter
    if (!counter) {
      ledger.recordUnknown(display)
      return
    }
    let measured: RemoteLineCount | null
    try {
      measured = await counter(ctx.sessionId, path, ctx.signal)
    } catch {
      measured = null
    }
    if (measured && 'lines' in measured) {
      ledger.recordLineRewrite(display, before.get(path) ?? 0, measured.lines)
      return
    }
    // A target that is not there was not written at all (a redirect this parser
    // could not place) → unknown; a directory or device is not an edit → no row.
    if (measured?.reason === 'not-file') return
    ledger.recordUnknown(display)
  }

  /**
   * An external tool. A name the hub has not admitted is refused with the reason,
   * because the model's next move differs: "not loaded" means run `tool::load`,
   * while a typo means search again.
   *
   * The two cases must not be confused. A name that names NO tool — because the
   * model spelled a built-in with different separators — used to land here and
   * read as "not loaded", which sent it to `tool::load` for something that was
   * already registered. So when nothing answers to the name anywhere, the reply
   * says so and names the closest registered tools instead.
   */
  private async callExtern(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<CallToolResult> {
    if (!this.extern!.isLoaded(name)) {
      const externNames = this.extern!.listLoaded?.().map((t) => t.name) ?? []
      const near = nearToolNames(name, [...this.registry.list().map((t) => t.name), ...externNames])
      const text = near.length
        ? `unknown tool: ${name} — 没有这个名字；已注册的相近工具：${near.join(' / ')}。工具名必须与 tools[] 完全一致（分隔符不能换写），不要调用 tool::load。`
        : `external tool not loaded: ${name} — call tool::load first (tool::search to find it)`
      return { content: [{ type: 'text', text }], isError: true }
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

/** Resolve when the tool finishes. An abort does not win the race: the tool is killed first, and this waits until that kill has settled. */
export function raceWithAbort<T>(
  p: Promise<T>,
  signal: AbortSignal,
  fallback: () => T,
): Promise<T> {
  if (signal.aborted)
    return p.then(
      () => fallback(),
      () => fallback(),
    )
  return new Promise((resolve, reject) => {
    let aborted = false
    const onAbort = () => {
      aborted = true
    }
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(aborted ? fallback() : v)
      },
      // REJECTED, not "aborted": resolving the fallback here is what silently
      // replaced every thrown tool error with `tool aborted`. Whoever called this
      // decides what a rejection means (the executor turns it into a tool error).
      (err) => {
        signal.removeEventListener('abort', onAbort)
        if (aborted) resolve(fallback())
        else reject(err)
      },
    )
  })
}
