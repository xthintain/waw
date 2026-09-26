/**
 * The in-process tools: JavaScript functions a plugin registers, held by server.
 *
 * WHY THIS EXISTS AT ALL
 *
 * Before it, a plugin's only way to offer a tool was to ship an MCP server and
 * spawn it. That made "add one function" mean "write a second program, cross a
 * process boundary and speak JSON-RPC to it" — and it made the examples two
 * files where one would do (`echo-tools.plugin.mjs` + `echo-mcp-server.mjs`).
 * The extension surface was technically open and practically hostile.
 *
 * This table is what closes that: a spec and a function, no wire. Everything
 * downstream is unchanged, because the table is reached through the same
 * `PluginConnection` an MCP server is — see `local-connection.ts`.
 *
 * WHY THE TABLE IS KEYED BY SERVER
 *
 * A local tool still belongs to a SERVER, exactly like an MCP one. That is not
 * bookkeeping for its own sake: it is what gives a plugin's tools a row in
 * `/plugins`, a switch to turn them off, a `reload` that re-reads them, and a
 * single `unregisterServer` that withdraws the whole set. A flat map of tools
 * would have none of that and would need all of it reinvented.
 */
import type { ExternCallResult, ExternTool } from './types.js'

/**
 * A tool's implementation, in this process.
 *
 * Allowed to throw: the hub does not catch it, and the tool executor turns the
 * rejection into a tool error the model can read. That is the same contract an
 * MCP server's failure comes back through, so a tool behaves the same whether it
 * is local or remote.
 */
export type LocalToolHandler = (
  args: Record<string, unknown>,
) => ExternCallResult | Promise<ExternCallResult>

/** What a plugin declares about one tool — everything but the function. */
export interface LocalToolSpec {
  name: string
  description?: string
  /** The JSON Schema the model is shown at `tool::load`. Omitted means no arguments. */
  inputSchema?: ExternTool['inputSchema']
}

interface Entry {
  spec: LocalToolSpec
  handler: LocalToolHandler
}

/** Every in-process tool, grouped by the server that offers it. */
export class LocalToolTable {
  private readonly byServer = new Map<string, Map<string, Entry>>()

  /** Add or replace one tool. The caller has already checked for a name clash. */
  set(serverId: string, spec: LocalToolSpec, handler: LocalToolHandler): void {
    let tools = this.byServer.get(serverId)
    if (!tools) {
      tools = new Map()
      this.byServer.set(serverId, tools)
    }
    tools.set(spec.name, { spec, handler })
  }

  /** Drop one tool. Returns whether it was there. */
  delete(serverId: string, name: string): boolean {
    return this.byServer.get(serverId)?.delete(name) ?? false
  }

  /**
   * Forget a server's tools entirely.
   *
   * Called when the server is REMOVED, never when it is merely torn down: a
   * plugin registers its handlers once, so a teardown that emptied the table
   * would make the next `reload` or re-enable produce a server with no tools and
   * no way to get them back.
   */
  drop(serverId: string): string[] {
    const tools = this.byServer.get(serverId)
    if (!tools) return []
    const names = [...tools.keys()]
    this.byServer.delete(serverId)
    return names
  }

  /** The tool names this server offers, in registration order. */
  names(serverId: string): string[] {
    return [...(this.byServer.get(serverId)?.keys() ?? [])]
  }

  has(serverId: string, name: string): boolean {
    return this.byServer.get(serverId)?.has(name) ?? false
  }

  /** One tool, as the catalogue wants it. `undefined` when the server has no such name. */
  toolOf(serverId: string, serverName: string, name: string): ExternTool | undefined {
    const entry = this.byServer.get(serverId)?.get(name)
    if (!entry) return undefined
    return {
      name: entry.spec.name,
      ...(entry.spec.description ? { description: entry.spec.description } : {}),
      inputSchema: entry.spec.inputSchema ?? { type: 'object', properties: {} },
      serverId,
      serverName,
    }
  }

  /** Every tool one server offers, as the catalogue wants them. */
  tools(serverId: string, serverName: string): ExternTool[] {
    const out: ExternTool[] = []
    for (const name of this.names(serverId)) {
      const t = this.toolOf(serverId, serverName, name)
      if (t) out.push(t)
    }
    return out
  }

  /**
   * Run one tool.
   *
   * An unknown name THROWS rather than returning an empty result: the hub only
   * routes names it has catalogued, so reaching here without an entry means the
   * table and the catalogue disagree, and a silent success would hide that.
   */
  async call(
    serverId: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<ExternCallResult> {
    const entry = this.byServer.get(serverId)?.get(name)
    if (!entry) throw new Error(`no such local tool: ${name}`)
    return entry.handler(args)
  }
}
