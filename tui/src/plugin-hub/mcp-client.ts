/**
 * One MCP server connection: connect, enumerate its tools, forward calls.
 *
 * The connection owns exactly one server's lifecycle. It knows nothing about the
 * built-in tools, and the built-in layer knows nothing about MCP — this file
 * speaks only the plugin ecosystem's own types, so neither side can grow a
 * dependency on the other.
 *
 * The SDK client and its transport are injected. That keeps the whole lifecycle
 * testable without spawning a process or opening a socket, and it keeps the SDK
 * behind one file: everything above works with `ExternTool` and `CallToolResult`
 * shapes this module produces.
 */
import { commandExists } from './command-exists.js'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { ExternTool, PluginServer } from './types.js'

/** The minimal result shape this module returns — text blocks, and whether it failed. */
export interface ExternCallResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

export interface McpConnectionDeps {
  client: Client
  transport: Transport
  timeoutMs?: number
}

/** Connect failures carry the server name, so a log line names what broke. */
export class PluginConnectError extends Error {
  constructor(
    readonly serverId: string,
    readonly serverName: string,
    cause: unknown,
  ) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    super(`plugin "${serverName}" (${serverId}) failed to connect: ${detail}`)
    this.name = 'PluginConnectError'
  }
}

const DEFAULT_TIMEOUT_MS = 120_000

/**
 * The reason behind a stdio connect failure, when the SDK cannot give one.
 *
 * A child that fails to SPAWN closes the transport, and the protocol layer reports
 * that closure — `MCP error -32000: Connection closed` — with nothing about why. If
 * the program is not on this machine, say so: that is the whole difference between
 * "your plugin is broken" and "you typed the wrong program".
 *
 * Returns null when there is nothing better to say, so the SDK's own message is
 * kept; this only ever ADDS a diagnosis to a failure that already happened.
 */
function spawnHint(server: PluginServer): Error | null {
  if (server.transport !== 'stdio' || !server.command) return null
  if (commandExists(server.command)) return null
  return new Error(
    `command not found: "${server.command}" — check the program name, or that it is installed and on PATH`,
  )
}

export class McpConnection {
  private readonly client: Client
  private readonly transport: Transport
  private readonly timeoutMs: number
  private connected = false

  constructor(
    private readonly server: PluginServer,
    deps: McpConnectionDeps,
  ) {
    this.client = deps.client
    this.transport = deps.transport
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  async connect(): Promise<void> {
    try {
      await this.client.connect(this.transport, { timeout: this.timeoutMs })
      this.connected = true
    } catch (err) {
      // Wrap so the failure names the server: an SDK error alone ("spawn
      // ENOENT") does not say WHICH plugin could not start.
      throw new PluginConnectError(this.server.id, this.server.name, spawnHint(this.server) ?? err)
    }
  }

  /** The tools this server offers, as the ecosystem's own type. */
  async listTools(): Promise<ExternTool[]> {
    const { tools } = await this.client.listTools(undefined, { timeout: this.timeoutMs })
    const seen = new Set<string>()
    return tools.map((t) => {
      // Two tools with one name in a single server would make "which ran?"
      // unanswerable, and the registry would reject the pair anyway — fail here
      // with the server named.
      if (seen.has(t.name)) {
        throw new Error(`server "${this.server.name}" offers a duplicate tool: ${t.name}`)
      }
      seen.add(t.name)
      return {
        name: t.name,
        ...(t.description ? { description: t.description } : {}),
        // MCP sends a full JSON Schema; cast to our looser shape and keep it
        // whole — `load` is where the model is meant to see it.
        inputSchema: (t.inputSchema ?? {
          type: 'object',
          properties: {},
        }) as ExternTool['inputSchema'],
        serverId: this.server.id,
        serverName: this.server.name,
      }
    })
  }

  /** Run one tool on the server, normalising the result to text blocks. */
  async call(name: string, args: Record<string, unknown>): Promise<ExternCallResult> {
    const raw = (await this.client.callTool({ name, arguments: args }, undefined, {
      timeout: this.timeoutMs,
    })) as {
      content?: ReadonlyArray<unknown>
      isError?: boolean
    }
    return {
      content: (raw.content ?? []).map((c) => {
        const b = c as { type?: string; text?: string }
        // A non-text block (image, resource) is kept as JSON rather than
        // dropped: a silently empty result reads as a tool that did nothing.
        return b.type === 'text' && typeof b.text === 'string'
          ? { type: 'text' as const, text: b.text }
          : { type: 'text' as const, text: JSON.stringify(c) }
      }),
      ...(raw.isError ? { isError: true } : {}),
    }
  }

  get id(): string {
    return this.server.id
  }

  async close(): Promise<void> {
    if (!this.connected) return
    this.connected = false
    try {
      await this.client.close()
    } catch {
      // A server that died on its own leaves nothing to close; that is not an
      // error worth surfacing at teardown.
    }
  }
}
