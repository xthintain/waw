/**
 * Which wire a plugin server speaks.
 *
 * The three supported transports are NOT interchangeable. A stdio server is a
 * child process the hub spawns and must reap; an http/sse server is somebody
 * else's process that can vanish without notice. Picking the wrong one is the
 * most common reason a plugin "just does not work", so the decision from a
 * stored declaration to a live transport happens in exactly one place.
 *
 * The SDK's transport classes are injected rather than imported here, so the
 * mapping can be tested without spawning a process or opening a socket.
 */
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { PluginServer, PluginTransport } from './types.js'

/** The three constructor shapes, injected. Structural, so tests can stand in. */
export interface TransportFactories {
  stdio: new (cfg: { command: string; args?: string[]; env?: Record<string, string> }) => Transport
  http: new (url: string) => Transport
  sse: new (url: string) => Transport
}

/** Raised when a declaration cannot produce a transport. Carries the plugin id. */
export class PluginTransportError extends Error {
  constructor(
    readonly pluginId: string,
    reason: string,
  ) {
    super(`cannot start plugin "${pluginId}": ${reason}`)
    this.name = 'PluginTransportError'
  }
}

/**
 * The transport a server will use, or null when its declaration is missing what
 * that transport needs (a stdio server with no command, an http one with no URL).
 *
 * A declared `http` whose URL ends in `/sse` resolves to SSE: gateways routinely
 * serve the older transport at that path, and trusting the label over the URL
 * there makes a working server look unreachable.
 */
export function resolveTransportKind(server: PluginServer): PluginTransport | null {
  if (server.transport === 'stdio') return server.command ? 'stdio' : null
  if (!server.url) return null
  if (server.transport === 'http') return /\/sse\/?$/i.test(server.url) ? 'sse' : 'http'
  return 'sse'
}

/**
 * Build the transport for one declaration.
 *
 * Only the DECLARED env is passed through — never the ambient process env, which
 * would hand a third-party server every credential this process holds.
 */
export function buildTransport(server: PluginServer, f: TransportFactories): Transport {
  const kind = resolveTransportKind(server)
  if (kind === null) {
    throw new PluginTransportError(
      server.id,
      server.transport === 'stdio' ? 'stdio needs a command' : `${server.transport} needs a url`,
    )
  }
  if (kind === 'stdio') {
    return new f.stdio({
      command: server.command!,
      ...(server.args ? { args: server.args } : {}),
      ...(server.env ? { env: server.env } : {}),
    })
  }
  return kind === 'sse' ? new f.sse(server.url!) : new f.http(server.url!)
}
