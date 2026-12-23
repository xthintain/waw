// Routes the listed desktop and plugin tools through the Rust `waw-tools`
// sidecar while leaving every frozen ToolDefinition untouched.
//
// Why a wrapper instead of editing each registrar: the tool NAME, description,
// usage, schema, source/scope/category live in the family file. Wrapping after
// registration ensures the Rust runtime cannot change what the model sees — it
// only owns execution. Missing binaries or missing native tools return an
// explicit error instead of silently falling back to TS; only remote
// `spec::*` (`host.fallbackTs`) and Lua `code::syntax` (`NATIVE_SYNTAX_FALLBACK`)
// delegate back to the original handler.
import type { CallToolResult, ToolContext } from '../../types.js'
import type { NativeToolPort } from '../../desktop-ports/types.js'
import type { ToolRegistry } from '../../tool-registry.js'
import { rustOnlyResult } from '../_result.js'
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

type RuntimeMode = 'rust'

type RootAllowingPort = NativeToolPort & {
  allowRoot?: (root: string) => Promise<void>
}

export type { RuntimeMode }

/** Native tool execution is Rust-only. */
export function nativeToolRuntimeMode(): RuntimeMode {
  return 'rust'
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
  beforeCall?: (
    name: string,
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<CallToolResult | undefined> | CallToolResult | undefined,
): void {
  if (!port) return
  const names = new Set<string>(NATIVE_TOOL_NAMES)
  for (const tool of registry.list()) {
    if (!names.has(tool.name)) continue
    if (port.supports && !port.supports(tool.name)) continue
    const original = registry.get(tool.name)?.handler
    if (!original) continue
    const name = tool.name
    registry.setHandler(name, async (args, ctx) => {
      const host = hostFor ? hostFor(name, args, ctx) : undefined
      if (host && host.fallbackTs === true) return original(args, ctx)
      if (!port.available()) return rustOnlyResult(name, port.unavailableReason())
      if (beforeCall) {
        const gate = await beforeCall(name, args, ctx)
        if (gate !== undefined) return gate
      }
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
      try {
        const result = withPatchEdits(name, args, await invoke())
        if (isNativeFallback(result)) return original(args, ctx)
        if (isMissingNativeTool(result)) {
          return rustOnlyResult(name, '当前 waw-tools 二进制未包含该工具，请重新构建')
        }
        onNativeResult?.(name, args, ctx, result)
        return result
      } catch (error) {
        // A transport/tool-runtime failure is a tool failure, not a reason to
        // silently reroute to a second implementation whose state may differ.
        return errorResult(error)
      }
    })
  }
}
