import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { DESKTOP_TOOL_NAMES } from '../desktop-tool-names.js'
import { registerDesktopMiscTools } from './misc.js'
import { registerDesktopFsTools } from './fs.js'
import { registerDesktopShellTools } from './shell.js'
import { registerDesktopWebTools } from './web.js'
import { registerDesktopCodeTools } from './code.js'
import { registerDesktopMemTools } from './mem.js'
import { registerDesktopWorkspaceTools } from './workspace.js'
import { registerDesktopSessionTools } from './session.js'
import { registerDesktopPlanGoalTools } from './plan-goal.js'
import { registerDesktopPluginTools } from './plugin.js'
import { registerDesktopWorkflowTools } from './workflow.js'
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
  registerDesktopMemTools(registry, ports.configDir)
  registerDesktopWorkspaceTools(registry, ports)
  registerDesktopSessionTools(registry, ports)
  registerDesktopPlanGoalTools(registry, ports)
  registerDesktopPluginTools(registry, ports)
  registerDesktopWorkflowTools(registry, ports)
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
