import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import type { OnDemandCatalog } from '../tool-search-load.js'
import { DESKTOP_TOOL_NAMES } from '../desktop-tool-names.js'
import { registerDesktopMiscTools } from './misc.js'
import { registerDesktopFsTools } from './fs.js'
import { registerDesktopShellTools } from './shell.js'
import { registerDesktopWebTools } from './web.js'
import { registerDesktopCodeTools } from './code.js'
import { registerDesktopWorkspaceTools } from './workspace.js'
import { registerDesktopSessionTools } from './session.js'
import { registerDesktopPluginTools } from './plugin.js'
import { registerDesktopSkillTools } from './skill.js'
import { registerDesktopSandboxBdyTools } from './sandbox-bdy.js'
import { registerDesktopBrowserUiLlmTools } from './browser-ui-llm.js'
import { registerDesktopReportTools } from './report.js'
import { registerDesktopSuggestTools } from './suggest.js'

/**
 * Register the full desktop-native tool surface (deduped names).
 *
 * `onDemand` is the run surface: the two discovery tools use it so the packs
 * that are registered here but not advertised can still be found and loaded.
 */
export function registerDesktopBuiltinTools(
  registry: ToolRegistry,
  ports: DesktopToolPorts,
  onDemand?: OnDemandCatalog,
): void {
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
  registerDesktopSandboxBdyTools(registry, (sessionId) => ports.rootFor(sessionId))
  registerDesktopBrowserUiLlmTools(registry, ports)
  registerDesktopReportTools(registry, ports.report)
  registerDesktopSuggestTools(registry, ports.suggest)

  const have = new Set(registry.list().map((t) => t.name))
  const missing = DESKTOP_TOOL_NAMES.filter((n) => !have.has(n))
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
