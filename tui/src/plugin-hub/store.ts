/**
 * Which plugin servers the ecosystem knows about, persisted to disk.
 *
 * The file holds DECLARATIONS, never live state: nothing here starts a process
 * or claims a server is running. So boot can read it cheaply, and a server that
 * is missing or broken costs nothing until something actually asks for its
 * tools.
 *
 * Reading is defensive by design. The store is a convenience — losing it costs a
 * re-import; refusing to boot costs the user the tool. So a corrupt file yields
 * an empty list, and a single malformed ENTRY costs only that entry rather than
 * the whole catalogue.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PluginOrigin, PluginServer, PluginTransport } from './types.js'

const TRANSPORTS: readonly PluginTransport[] = ['stdio', 'http', 'sse']
const ORIGINS: readonly PluginOrigin[] = ['local', 'import', 'config']

/** Coerce one stored entry into a server, or reject it. */
export function parsePluginServer(raw: unknown): PluginServer | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  if (!TRANSPORTS.includes(r.transport as PluginTransport)) return null

  const transport = r.transport as PluginTransport
  const command = typeof r.command === 'string' ? r.command : undefined
  const url = typeof r.url === 'string' ? r.url : undefined
  // A stdio server needs a program; an http/sse one needs a URL. Without the
  // field its transport needs, the entry can never start — drop it now rather
  // than surfacing a failure later.
  if (transport === 'stdio' ? !command : !url) return null

  return {
    id: r.id,
    name: typeof r.name === 'string' && r.name ? r.name : r.id,
    transport,
    ...(command ? { command } : {}),
    ...(Array.isArray(r.args)
      ? { args: r.args.filter((a): a is string => typeof a === 'string') }
      : {}),
    ...(r.env && typeof r.env === 'object' && !Array.isArray(r.env)
      ? { env: r.env as Record<string, string> }
      : {}),
    ...(url ? { url } : {}),
    origin: ORIGINS.includes(r.origin as PluginOrigin) ? (r.origin as PluginOrigin) : 'config',
    ...(r.autoLoad === true ? { autoLoad: true } : {}),
    // Only the switched-off state is written: absent means enabled, which is what
    // a file written before this field existed must keep meaning.
    ...(r.enabled === false ? { enabled: false } : {}),
  }
}

export class PluginStore {
  private readonly servers = new Map<string, PluginServer>()

  constructor(private readonly path: string) {
    this.load()
  }

  private load(): void {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch {
      return // no file yet — an empty catalogue is the correct start
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return // unreadable: start empty, never throw
    }
    const list = (parsed as { servers?: unknown })?.servers
    if (!Array.isArray(list)) return
    for (const raw of list) {
      const s = parsePluginServer(raw)
      if (s) this.servers.set(s.id, s) // one bad entry costs only itself
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(
        this.path,
        JSON.stringify({ servers: [...this.servers.values()] }, null, 2),
        'utf8',
      )
    } catch {
      // A failed write must not take the session down; the in-memory list stays
      // authoritative for this run.
    }
  }

  list(): PluginServer[] {
    return [...this.servers.values()]
  }

  get(id: string): PluginServer | undefined {
    return this.servers.get(id)
  }

  /** Add or replace one server by id. */
  upsert(server: PluginServer): void {
    this.servers.set(server.id, server)
    this.persist()
  }

  /** Remove one server; true when it was there. */
  remove(id: string): boolean {
    const had = this.servers.delete(id)
    if (had) this.persist()
    return had
  }
}
