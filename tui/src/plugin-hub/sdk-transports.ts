/**
 * The production transport factories — the SDK's classes, bound to the shapes
 * `buildTransport` expects.
 *
 * Kept apart from `transports.ts` so that file stays pure and testable: this is
 * the only place the SDK is imported for transports, which means a change in the
 * SDK's constructor signatures lands here and nowhere else.
 *
 * `env` handling is deliberate. An MCP server often needs PATH and a few
 * platform variables to start at all, so those are forwarded; everything else
 * must be declared. Forwarding the whole ambient environment would hand a
 * third-party server every credential this process holds.
 */
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { TransportFactories } from './transports.js'

/** Variables a child process needs to start and resolve its own program. */
const PASSTHROUGH_ENV = ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT']

/** The ambient essentials plus whatever the declaration asks for. */
export function childEnv(declared?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of PASSTHROUGH_ENV) {
    const v = process.env[k]
    if (typeof v === 'string') out[k] = v
  }
  return { ...out, ...declared }
}

export const sdkTransports: TransportFactories = {
  stdio: class extends StdioClientTransport {
    constructor(cfg: { command: string; args?: string[]; env?: Record<string, string> }) {
      super({
        command: cfg.command,
        args: cfg.args ?? [],
        env: childEnv(cfg.env),
        // stderr is the server's log channel; letting it inherit keeps a
        // crashing plugin's own output visible instead of vanishing.
        stderr: 'inherit',
      })
    }
  },
  http: class extends StreamableHTTPClientTransport {
    constructor(url: string) {
      super(new URL(url))
    }
  },
  sse: class extends SSEClientTransport {
    constructor(url: string) {
      super(new URL(url))
    }
  },
}
