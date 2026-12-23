// Routes a small, explicitly listed set of desktop tools through the Rust
// sidecar while leaving every definition untouched.
//
// Why a wrapper instead of editing each registrar: the tool NAME, description,
// usage, schema, source/scope/category and the TS handler all live in the
// family file. Wrapping after registration means a Rust build can never change
// what the model sees — it can only change where the call executes. The TS
// handler stays in place as the reference implementation and the fallback.
//
// Modes (WAW_TOOL_RUNTIME):
//   rust    default; call Rust, fall back to TS only when the binary is unavailable
//   ts      no Rust call
//   shadow  call TS, also call Rust for side-effect-free tools, log any diff,
//           and return the TS result
import type { CallToolResult, ToolContext } from '../../types.js'
import type { NativeToolPort } from '../../desktop-ports/types.js'
import type { ToolRegistry } from '../../tool-registry.js'
import { sanitizeApplyPatchArgs } from '../apply-patch-text.js'
import { parsePatchFileEdits } from '../patch-edits.js'

/**
 * The first slice. Keep this list in sync with `native/waw-tools/src/tools/mod.rs`:
 * a name here without an implementation is harmless (the call returns an
 * `isError` result), but it means the flag was flipped too early.
 */
export const NATIVE_TOOL_NAMES = [
  'misc::echo',
  'misc::calc',
  'misc::now',
  'fs::read_file',
  'fs::write_file',
  'fs::stat_path',
  'fs::list_dir',
  'fs::mkdir',
  'fs::remove',
  'fs::move',
  'skill::read',
  'code::map',
  'code::syntax',
  'github::inspect',
  'github::search',
  'web::fetch',
  'web::search',
  'cmd::apply_patch',
  'cmd::goal::get',
  'cmd::goal::update',
  'cmd::goal::control',
  'llm::list_models',
  'cmd::plan::create',
  'cmd::plan::add_todo',
  'cmd::plan::update_todo',
  'cmd::plan::delete_todo',
  'cmd::plan::update',
  'cmd::plan::clear',
  'cmd::plan::get',
  'sandbox::envd',
  'bdy::ls',
  'bdy::search',
  'bdy::mkdir',
  'bdy::rm',
  'bdy::cp',
  'bdy::mv',
  'mem::create_entities',
  'mem::create_relations',
  'mem::add_observations',
  'mem::delete_entities',
  'mem::delete_observations',
  'mem::delete_relations',
  'mem::read_graph',
  'mem::search_nodes',
  'mem::open_nodes',
  'spec::index',
  'spec::read',
  'spec::new',
  'spec::specify',
  'spec::clarify',
  'spec::plan',
  'spec::research',
  'spec::data-model',
  'spec::contracts',
  'spec::quickstart',
  'spec::tasks',
  'spec::tests',
  'spec::analyze',
  'spec::checklist',
  'spec::implement',
  'spec::verify',
  'spec::constitution',
] as const

/**
 * Shadow mode must never run a destructive tool twice. These names are
 * side-effect-free; everything else is simply not double-run.
 */
const SHADOW_SAFE = new Set<string>([
  'misc::echo',
  'misc::calc',
  'fs::read_file',
  'fs::stat_path',
  'fs::list_dir',
  'skill::read',
  'code::map',
  'code::syntax',
  'github::inspect',
  'github::search',
  'web::fetch',
  'web::search',
  'mem::read_graph',
  'mem::search_nodes',
  'mem::open_nodes',
  'llm::list_models',
])

type RuntimeMode = 'ts' | 'rust' | 'shadow'

type RootAllowingPort = NativeToolPort & {
  allowRoot?: (root: string) => Promise<void>
}

export type { RuntimeMode }

function runtimeMode(): RuntimeMode {
  const raw = (process.env.WAW_TOOL_RUNTIME ?? '').trim().toLowerCase()
  if (raw === 'ts') return 'ts'
  if (raw === 'shadow') return 'shadow'
  return 'rust'
}

/** Shell execution uses the native job only in `rust`, never in `shadow`. */
export function nativeToolRuntimeMode(): RuntimeMode {
  return runtimeMode()
}

function errorResult(error: unknown): CallToolResult {
  const text = error instanceof Error ? error.message : String(error)
  return { content: [{ type: 'text', text }], isError: true }
}

function isMissingNativeTool(result: CallToolResult): boolean {
  if (result.isError !== true) return false
  return result.content.some(
    (block) =>
      block.type === 'text' && block.text.includes('unknown tool (not implemented in waw-tools)'),
  )
}

/** `code::syntax` uses luaparse for Lua; the native engine asks for the TS tool. */
const NATIVE_SYNTAX_FALLBACK = '__waw_native_syntax_ts_fallback__'

function isNativeFallback(result: CallToolResult): boolean {
  return result.content.some(
    (block) => block.type === 'text' && block.text === NATIVE_SYNTAX_FALLBACK,
  )
}

function comparable(result: CallToolResult): string {
  // list_dir order is filesystem order; sort it so a real difference is not
  // hidden behind (or invented by) readdir ordering.
  const content = result.content.map((block) => {
    if (block.type !== 'text') return block
    try {
      const value = JSON.parse(block.text) as unknown
      if (
        value &&
        typeof value === 'object' &&
        Array.isArray((value as { entries?: unknown }).entries)
      ) {
        const entries = (value as { entries: Array<{ name?: string }> }).entries
        entries.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')))
      }
      return { ...block, text: JSON.stringify(value) }
    } catch {
      return block
    }
  })
  return JSON.stringify({ content, isError: result.isError === true })
}

/**
 * The Rust side returns the same text as the TS handler but not the `edits`
 * ledger. Keep that ledger in one place: parse the already-sanitized patch
 * with the TS parser and attach it exactly where `withEdits` would have.
 */
function withPatchEdits(
  name: string,
  args: Record<string, unknown>,
  result: CallToolResult,
): CallToolResult {
  if (name !== 'cmd::apply_patch' || result.isError === true) return result
  const sanitized = sanitizeApplyPatchArgs(args)
  const record =
    sanitized && typeof sanitized === 'object' ? (sanitized as Record<string, unknown>) : {}
  const patch = typeof record.patch === 'string' ? record.patch : ''
  const edits = parsePatchFileEdits(patch)
  return edits.length > 0 ? { ...result, edits } : result
}

export function applyNativeToolRuntime(
  registry: ToolRegistry,
  port: NativeToolPort | undefined,
  resolveRoot: (sessionId?: string | null) => string,
  hostFor?: (
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Record<string, unknown> | undefined,
  onNativeResult?: (
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
    result: CallToolResult,
  ) => void,
): void {
  if (!port) return
  const mode = runtimeMode()
  if (mode === 'ts') return
  const names = new Set<string>(NATIVE_TOOL_NAMES)
  for (const tool of registry.list()) {
    if (!names.has(tool.name)) continue
    if (port.supports && !port.supports(tool.name)) continue
    const original = registry.get(tool.name)?.handler
    if (!original) continue
    const name = tool.name
    registry.setHandler(name, async (args, ctx) => {
      if (!port.available()) return original(args, ctx)
      const host = hostFor ? hostFor(name, args, ctx) : undefined
      if (host && host.fallbackTs === true) return original(args, ctx)
      // Internal fields are not part of the model-facing schema: configDir
      // carries the token path, and goal tools need the raw session id for
      // `<workspace>/.waw/goals/<sessionKey>.json`.
      const nativeArgs: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(args)) {
        if (!key.startsWith('__')) nativeArgs[key] = value
      }
      if (host && typeof host.configDir === 'string') nativeArgs.__configDir = host.configDir
      if (host && typeof host.sessionId === 'string') nativeArgs.__sessionId = host.sessionId
      if (host && typeof host.skillsDir === 'string') nativeArgs.__skillsDir = host.skillsDir
      if (host && typeof host.templatesDir === 'string') {
        nativeArgs.__templatesDir = host.templatesDir
      }
      if (host && Array.isArray(host.models)) nativeArgs.__models = host.models
      if (host && typeof host.activeModelId === 'string') {
        nativeArgs.__activeModelId = host.activeModelId
      }
      if (host && Array.isArray(host.featureSteps)) {
        nativeArgs.__featureSteps = host.featureSteps
      }
      const trustedRoot =
        host && typeof host.workspaceRoot === 'string'
          ? host.workspaceRoot
          : resolveRoot(ctx.sessionId)
      const invoke = async () => {
        const rootPort = port as RootAllowingPort
        if (typeof rootPort.allowRoot === 'function') {
          await rootPort.allowRoot(trustedRoot)
        }
        return port.call(name, nativeArgs, {
          workspaceRoot: trustedRoot,
          sessionId: ctx.sessionId,
          ...(host ? { host } : {}),
          // The netdisk handlers own a 20s/60s bdy-core timeout; the outer RPC
          // must outlive that budget so the Go error, not a transport timeout,
          // reaches the model.
          ...(name.startsWith('bdy::') ? { timeoutMs: 70_000 } : {}),
          signal: ctx.signal,
        })
      }
      if (mode === 'rust') {
        try {
          const result = withPatchEdits(name, args, await invoke())
          if (isNativeFallback(result)) return original(args, ctx)
          if (isMissingNativeTool(result)) {
            // A stale binary (or a build without this family) must not turn a
            // working TS tool into an error. Say so once per call on stderr;
            // the model still gets the reference implementation.
            process.stderr.write(`[waw-tools] ${name} is not in this binary; using TS\n`)
            return original(args, ctx)
          }
          onNativeResult?.(name, args, ctx, result)
          return result
        } catch (error) {
          // A transport/tool-runtime failure is a tool failure, not a reason to
          // silently reroute to a second implementation whose state may differ.
          return errorResult(error)
        }
      }
      // shadow: the reference result wins. Side-effect-free calls are compared;
      // destructive ones are not executed twice.
      const reference = await original(args, ctx).catch((error: unknown) => errorResult(error))
      if (!SHADOW_SAFE.has(name)) return reference
      try {
        const native = await invoke()
        if (isNativeFallback(native)) return reference
        if (comparable(reference) !== comparable(native)) {
          process.stderr.write(
            `[waw-tools] shadow mismatch ${name}: ts=${comparable(reference).slice(0, 500)} rust=${comparable(native).slice(0, 500)}\n`,
          )
        }
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        process.stderr.write(`[waw-tools] shadow call failed ${name}: ${text}\n`)
      }
      return reference
    })
  }
}
