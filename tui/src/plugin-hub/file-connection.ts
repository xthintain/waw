/**
 * A skill book's "connection": it is on disk, it is always ready, and it offers
 * nothing the model can call.
 *
 * `LocalConnection` cannot stand in for it — that one throws when no function is
 * registered, and a book legitimately has none. This one exists so `transport:
 * 'file'` flows through the ordinary connect/listTools/close path and the hub
 * never needs a second special case.
 */
import type { ExternCallResult, ExternTool, PluginConnection, PluginServer } from './types.js'

export class FileConnection implements PluginConnection {
  readonly id: string

  constructor(private readonly server: PluginServer) {
    this.id = server.id
  }

  async connect(): Promise<void> {
    // Nothing to start: the directory was checked when it was installed.
  }

  async listTools(): Promise<ExternTool[]> {
    return []
  }

  async call(name: string): Promise<ExternCallResult> {
    throw new Error(
      `skill book "${this.server.id}" offers no tools — read it with skill::read instead of calling "${name}"`,
    )
  }

  async close(): Promise<void> {
    // Nothing to release.
  }
}
