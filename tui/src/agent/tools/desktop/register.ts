import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import type { CallToolResult, ToolContext } from '../../types.js'
import type { OnDemandCatalog } from '../tool-search-load.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DESKTOP_TOOL_NAMES, HOST_SURFACE_TOOLS } from '../desktop-tool-names.js'
import { registerDesktopMiscTools } from './misc.js'
import { registerDesktopHostTools } from './host.js'
import { registerDesktopFsTools } from './fs.js'
import { registerDesktopShellTools } from './shell.js'
import { registerDesktopWebTools } from './web.js'
import { registerDesktopCodeTools } from './code.js'
import { registerDesktopWorkspaceTools } from './workspace.js'
import { registerDesktopSessionTools } from './session.js'
import { registerDesktopPluginTools } from './plugin.js'
import { registerDesktopSkillTools } from './skill.js'
import { registerDesktopSandboxTools } from './sandbox.js'
import { bdyConfirmGate, registerDesktopBdyTools } from './bdy.js'
import { registerDesktopTreeTools } from './tree.js'
import { registerDesktopBrowserUiLlmTools } from './browser-ui-llm.js'
import { registerDesktopReportTools } from './report.js'
import { registerDesktopSuggestTools } from './suggest.js'
import { applyNativeToolRuntime } from './native-runtime.js'
import { getRemoteWorkspace } from '../../session-workspace.js'
import { createPlanSnapshotStore } from '../../../plugins/plan/snapshot.js'
import type { Plan } from '../../../plugins/plan/store.js'
import { specTemplatesDir } from '../../../plugins/spec/templates.js'

/**
 * The goal plugin emits `goal_updated` from its TS handler. When the execution
 * layer moves to Rust, that handler no longer runs, so the wrapper replays the
 * event from the native result. `clear` is the one case where the result says
 * `goal: null` but the event carries the cleared record, hence the disk read.
 */
export function emitNativeGoal(
  ports: DesktopToolPorts,
  name: string,
  ctx: ToolContext,
  result: CallToolResult,
): void {
  if (!name.startsWith('cmd::goal::') || name === 'cmd::goal::get') return
  if (result.isError === true) return
  const text = result.content.find((block) => block.type === 'text')?.text
  if (!text) return
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return
  }
  if (!parsed || typeof parsed !== 'object' || !('goal' in parsed)) return
  let goal = (parsed as { goal: unknown }).goal
  if (name === 'cmd::goal::control' && goal === null) {
    if ((parsed as { cleared?: unknown }).cleared !== true) return
    const id = ctx.sessionId
    const key = id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
    try {
      goal = JSON.parse(
        readFileSync(join(ports.workspaceRoot, '.waw', 'goals', `${key}.json`), 'utf8'),
      ) as unknown
    } catch {
      // A missing/unreadable file still means "no active goal"; the feed can
      // clear the bar even if the cleared record is gone.
    }
  }
  ports.emit?.(
    { type: 'goal_updated', goal: goal as never, sessionId: ctx.sessionId },
    ctx.sessionId,
  )
}

/**
 * The plan plugin emits `plan_updated` and writes a configDir snapshot from its
 * TS service. When `cmd::plan::*` mutates the plan file via Rust, replay both
 * side effects from the persisted session file so the Plan UI and restart
 * restore stay in sync.
 */
export function emitNativePlan(
  ports: DesktopToolPorts,
  name: string,
  ctx: ToolContext,
  result: CallToolResult,
): void {
  if (!name.startsWith('cmd::plan::') || name === 'cmd::plan::get') return
  if (result.isError === true) return
  const snapshots = createPlanSnapshotStore(ports.configDir)
  if (name === 'cmd::plan::clear') {
    const text = result.content.find((block) => block.type === 'text')?.text
    if (!text) return
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as { cleared?: unknown }).cleared !== true
    ) {
      return
    }
    ports.emit?.({ type: 'plan_updated', plan: null, sessionId: ctx.sessionId }, ctx.sessionId)
    void snapshots.save(null, ctx.sessionId).catch(() => {})
    return
  }
  const id = ctx.sessionId
  const key = id && /^[a-zA-Z0-9_-]{1,64}$/.test(id) ? id : 'current'
  let plan: Plan | null = null
  try {
    plan = JSON.parse(
      readFileSync(join(ports.workspaceRoot, '.waw', 'plans', `${key}.json`), 'utf8'),
    ) as Plan
  } catch {
    return
  }
  if (!plan || typeof plan !== 'object' || (plan as { status?: unknown }).status === 'cleared') {
    return
  }
  ports.emit?.({ type: 'plan_updated', plan, sessionId: ctx.sessionId }, ctx.sessionId)
  void snapshots.save(plan, ctx.sessionId).catch(() => {})
}

/**
 * Register the full desktop-native tool surface (deduped names).
 *
 * `onDemand` is the run surface: the two discovery tools use it so the packs
 * that are registered here but not advertised can still be found and loaded.
 */
type RootAllowingPort = NonNullable<DesktopToolPorts['nativeTools']> & {
  allowRoot?: (root: string) => Promise<void>
}

export function registerDesktopBuiltinTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
  onDemand?: OnDemandCatalog,
): void {
  const rootPort = ports.nativeTools as RootAllowingPort | undefined
  if (rootPort && typeof rootPort.allowRoot === 'function') {
    void rootPort.allowRoot(ports.workspaceRoot).catch(() => {})
  }
  registerDesktopMiscTools(registry)
  // Root is read per call (not captured), keyed by the calling conversation: a
  // project is bound per session, so two chats must not share one directory —
  // and workspace::switch must reach the next call in that session only.
  registerDesktopFsTools(registry, (sessionId) => ports.rootFor(sessionId))
  registerDesktopShellTools(registry, ports)
  registerDesktopWebTools(registry, (sessionId) => ports.rootFor(sessionId))
  registerDesktopCodeTools(registry, (sessionId) => ports.rootFor(sessionId))
  registerDesktopWorkspaceTools(registry, ports)
  registerDesktopSessionTools(registry, ports)
  registerDesktopPluginTools(registry, ports, onDemand)
  registerDesktopSkillTools(registry, ports)
  // `workflow::*` is registered by the bundled `workflow` plugin (loaded before
  // this function runs), not here: the graph engine is a mechanism with its own
  // switch, not a desktop tool family.
  registerDesktopSandboxTools(registry, (sessionId) => ports.rootFor(sessionId))
  // The netdisk tools answer honestly without a port (`bdy::*` stays in the
  // catalogue); only a host that owns a bdy-core child can actually run them.
  registerDesktopBdyTools(registry, ports.bdy)
  // The tree pack is registered only where the host can serve it; the surface
  // gate still decides per conversation whether a node-tree project sees it.
  if (ports.tree) registerDesktopTreeTools(registry, ports, ports.tree)
  registerDesktopBrowserUiLlmTools(registry, ports)
  // The two drawable surfaces are registered ONLY where their port exists:
  // `ui::report` writes blocks a pane renders and `ui::suggest` draws chips under
  // the last message. A host with neither (the terminal) omits the port, and the
  // tool is then absent from the catalogue instead of failing on first use.
  if (ports.report) registerDesktopReportTools(registry, ports.report)
  if (ports.suggest) registerDesktopSuggestTools(registry, ports.suggest)
  // Only a host that can replace its own process offers the restart tool; the
  // terminal and the stdio host have no supervisor behind them.
  if (ports.hostRestart) registerDesktopHostTools(registry, ports.hostRestart)

  // Optional Rust execution layer. Applied AFTER registration so the family
  // definitions are the ones that stay on the wire; see native-runtime.ts.
  applyNativeToolRuntime(
    registry,
    ports.nativeTools,
    (sessionId) => ports.rootFor(sessionId),
    (name, args, ctx) => {
      if (name.startsWith('bdy::')) {
        return ports.bdy ? { configDir: ports.configDir } : undefined
      }
      if (name === 'github::inspect' || name === 'github::search') {
        return { configDir: ports.configDir }
      }
      if (name.startsWith('mem::')) return { configDir: ports.configDir }
      if (name.startsWith('cmd::goal::')) {
        return { sessionId: ctx.sessionId, workspaceRoot: ports.workspaceRoot }
      }
      if (name.startsWith('cmd::plan::')) {
        const featureSteps =
          name === 'cmd::plan::create' ? ports.planFeatureSteps?.(ctx.sessionId) : undefined
        return {
          sessionId: ctx.sessionId,
          workspaceRoot: ports.workspaceRoot,
          ...(featureSteps && featureSteps.length > 0 ? { featureSteps } : {}),
        }
      }
      if (name.startsWith('spec::')) {
        if (getRemoteWorkspace(ctx.sessionId)) return { fallbackTs: true }
        const templatesDir = specTemplatesDir()
        return {
          skillsDir: ports.config.skillsDir,
          ...(templatesDir ? { templatesDir } : {}),
        }
      }
      if (name === 'llm::list_models') {
        return {
          models: ports.models.list(),
          activeModelId: ports.config.llm.model,
        }
      }
      if (name !== 'skill::read') return undefined
      const id = String(args.id ?? '').trim()
      const statuses = ports.plugins.status()
      const servers = ports.plugins.listServers()
      const server = servers.find((s) => s.id === id)
      const status = statuses.find((s) => s.id === id)
      const available = servers
        .filter((s) => s.transport === 'file')
        .filter((s) => {
          const st = statuses.find((x) => x.id === s.id)
          return !st || st.enabled !== false
        })
        .map((s) => s.id)
      return {
        skillsDir: ports.config.skillsDir,
        available,
        skill:
          server && server.transport === 'file'
            ? {
                id: server.id,
                name: server.name,
                files: server.skill?.files ?? [],
                enabled: status ? status.enabled !== false : true,
              }
            : null,
      }
    },
    (name, _args, ctx, result) => {
      emitNativeGoal(ports, name, ctx, result)
      emitNativePlan(ports, name, ctx, result)
    },
    (name, args, ctx) => {
      if (name === 'bdy::rm' || name === 'bdy::cp' || name === 'bdy::mv') {
        return bdyConfirmGate(name, args, ctx, ports.bdy)
      }
      return undefined
    },
  )

  // The assertion is about the CORE pack: every name that is not a host surface
  // must be registered, so a renamed tool or a dropped registrar fails loudly at
  // boot rather than disappearing from the surface the model is given.
  const have = new Set(registry.list().map((t) => t.name))
  const missing = DESKTOP_TOOL_NAMES.filter((n) => !HOST_SURFACE_TOOLS.has(n) && !have.has(n))
  if (missing.length > 0) {
    throw new Error(`desktop tools missing registration: ${missing.join(', ')}`)
  }
}

export function listDesktopRegisteredNames(registry: ToolRegistry): string[] {
  return registry
    .list()
    .map((t) => t.name)
    .sort()
}
