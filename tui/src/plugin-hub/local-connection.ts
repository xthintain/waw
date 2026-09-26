/**
 * A `PluginConnection` over in-process functions.
 *
 * The whole point is how LITTLE is here. The hub does not have a local-tool path;
 * it has a connection path, and this is the second implementation of it. So a
 * local tool is catalogued, searched, loaded, gated, called, counted and torn
 * down by exactly the code an MCP tool goes through — if those ever diverge, the
 * divergence is a bug in the hub, not a difference of kind.
 *
 * `connect` and `close` have nothing to do and say so, rather than being left
 * out: the hub awaits both for every server, and a connection that quietly lacked
 * them would be a special case at each call site.
 *
 * `listTools` THROWS for a name the table does not hold. That cannot happen
 * through the hub (it registers what the table reports), and if it ever does, the
 * honest outcome is a failed start that names the tool — not a server that comes
 * up one tool short with nobody told.
 */
import type { LocalToolTable } from './local-tools.js'
import type { ExternCallResult, ExternTool, PluginConnection, PluginServer } from './types.js'

export class LocalConnection implements PluginConnection {
  constructor(
    private readonly server: PluginServer,
    private readonly table: LocalToolTable,
  ) {}

  /** Nothing to bring up: the tools are already in this process. */
  async connect(): Promise<void> {}

  async listTools(): Promise<ExternTool[]> {
    const tools = this.table.tools(this.server.id, this.server.name)
    if (tools.length === 0) {
      throw new Error(`local plugin "${this.server.name}" declares no tools`)
    }
    return tools
  }

  call(name: string, args: Record<string, unknown>): Promise<ExternCallResult> {
    return this.table.call(this.server.id, name, args)
  }

  /** Nothing to release: no process, no socket, no handles. */
  async close(): Promise<void> {}

  get id(): string {
    return this.server.id
  }
}
