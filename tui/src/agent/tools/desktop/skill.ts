/**
 * Desktop registration of `skill::read`.
 *
 * The tool itself is not desktop-specific — a skill book is advertised in every
 * mode, so the CLI registers the same implementation. This file only adapts the
 * desktop ports to it.
 */
import type { ToolRegistry } from '../../tool-registry.js'
import type { DesktopToolPorts } from '../../desktop-ports/types.js'
import { registerSkillReadTool } from '../skill-read.js'

export function registerDesktopSkillTools(registry: ToolRegistry, ports: DesktopToolPorts): void {
  registerSkillReadTool((def, handler) => registry.upsert(def, handler), {
    skillsDir: ports.config.skillsDir,
    hub: ports.plugins,
  })
}
