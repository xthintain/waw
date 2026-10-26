/**
 * `plugin::help` — the ecosystem's own help, as a built-in tool.
 *
 * BUILT-IN, and for the same reason `tool::search`/`tool::load` are: the help for
 * the plugin ecosystem cannot live IN a plugin. A plugin that failed to load
 * would take the explanation of why with it, and an author debugging exactly that
 * is the person who needs it most. The built-ins are the only code that knows the
 * ecosystem exists, so this belongs beside them.
 *
 * The text is not written here — it is `plugin/help.ts`, shared with the `h` view
 * in `/plugins`, so the model and the human read one contract rather than two.
 */
import type { CallToolResult, ToolDefinition, ToolHandler } from '../types.js'
import type { PluginHub } from '../../plugin-hub/hub.js'
import { resolveConfigDir } from '../../config/index.js'
import { formatPluginHelp } from '../../plugin/help.js'

export const PLUGIN_HELP_NAME = 'plugin::help'

const HELP_DEF: ToolDefinition = {
  name: PLUGIN_HELP_NAME,
  description:
    'Explain the waw-tui plugin ecosystem: where a plugin file goes, the full `api` a plugin is handed (mount UI, register tools, declare a server, insert a pipeline stage), how its tools are gated behind tool::search/tool::load, why failures are refusals rather than exceptions, and a minimal plugin skeleton that runs as-is. Also documents the desktop browser half of the same file: api.ui replace/wrap/before/after/hide over stable slot ids, api.css stylesheet management, and `when` gates that apply either only while the plugin’s own persisted setting says so. Call this when writing a plugin or when asked how plugins are written, loaded, or allowed to restyle the shell.',
  inputSchema: { type: 'object', properties: {} },
  usage: '返回插件接入契约与最小骨架。',
  source: 'builtin',
  category: 'plugin',
}

export function createPluginHelpHandler(hub: PluginHub): ToolHandler {
  return async (): Promise<CallToolResult> => {
    try {
      const text = formatPluginHelp({
        configDir: resolveConfigDir(),
        // Read LIVE, so the help says what is loaded now rather than what was.
        servers: hub.status().map((s) => ({ id: s.id, state: s.state, toolCount: s.toolCount })),
      })
      return { content: [{ type: 'text', text }] }
    } catch (err) {
      // A help tool that throws is worse than useless: it is the one call made
      // when something is already wrong.
      return {
        content: [
          {
            type: 'text',
            text: `plugin::help failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      }
    }
  }
}

/** Register it against the hub's face, like the other two built-ins. */
export function registerPluginHelpTool(
  register: (def: ToolDefinition, handler: ToolHandler) => void,
  hub: PluginHub,
): void {
  register(HELP_DEF, createPluginHelpHandler(hub))
}
