import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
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

/** Register the full desktop-native tool surface (deduped names). */
export function registerDesktopBuiltinTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  registerDesktopMiscTools(registry)
  // Root is read per call (not captured): workspace::switch must immediately
  // redirect fs/web/code tools for the rest of the session.
  registerDesktopFsTools(registry, () => ports.workspaceRoot)
  registerDesktopShellTools(registry, ports)
  registerDesktopWebTools(registry, () => ports.workspaceRoot)
  registerDesktopCodeTools(registry, () => ports.workspaceRoot)
  registerDesktopWorkspaceTools(registry, ports)
  registerDesktopSessionTools(registry, ports)
  registerDesktopPluginTools(registry, ports)
  registerDesktopSkillTools(registry, ports)
  // `workflow::*` is registered by the bundled `workflow` plugin (loaded before
  // this function runs), not here: the graph engine is a mechanism with its own
  // switch, not a desktop tool family.
  registerDesktopSandboxBdyTools(registry, () => ports.workspaceRoot)
  registerDesktopBrowserUiLlmTools(registry, ports)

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
