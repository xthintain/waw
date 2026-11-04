/**
 * Which plugin servers the ecosystem knows about, persisted to disk.
 *
 * The file holds DECLARATIONS, never live state: nothing here starts a process
 * or claims a server is running. So boot can read it cheaply, and a server that
 * is missing or broken costs nothing until something actually asks for its
 * tools.
 *
 * WHY THE OFF-DECISION IS STORED SEPARATELY FROM THE DECLARATION
 *
 * A server a plugin brings is declared BY THE PLUGIN (`api.addServer`), and the
 * host takes that declaration back when the plugin unloads — which, on a clean
 * quit, is every single time. So for exactly those servers the declaration is
 * ephemeral. A switch kept ON the declaration would therefore be erased on the
 * way out, and the plugin's re-declaration on the next boot would silently turn
 * the server back on: the user's `d` forgotten, with nothing to explain it.
 *
 * So the two are split by OWNERSHIP. The declaration belongs to the plugin and
 * may come and go; the off-decision belongs to the user and is kept until they
 * switch the server back on. `remove()` therefore takes the declaration and
 * leaves the decision alone — a removal says something about the declaration,
 * not about what the user decided.
 *
 * Reading is defensive by design. The store is a convenience — losing it costs a
 * re-import; refusing to boot costs the user the tool. So a corrupt file yields
 * an empty list, and a single malformed ENTRY costs only that entry rather than
 * the whole catalogue.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PluginOrigin, PluginServer, PluginTransport, SkillBookMeta } from './types.js'
import { SKILL_FILES_MAX } from './skill-book/types.js'

const TRANSPORTS: readonly PluginTransport[] = ['stdio', 'http', 'sse', 'file']
const ORIGINS: readonly PluginOrigin[] = ['local', 'import', 'config', 'skill']

/** Skill metadata is user-editable JSON: keep only the fields with a known shape. */
export function parseSkillBookMeta(raw: unknown): SkillBookMeta | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const source = r.source
  if (source !== 'github' && source !== 'clawhub' && source !== 'builtin') return null
  const ref = typeof r.ref === 'string' ? r.ref.trim() : ''
  if (!ref) return null
  const text = (key: string): string | undefined => {
    const value = r[key]
    return typeof value === 'string' && value.trim() ? value : undefined
  }
  const files = Array.isArray(r.files)
    ? r.files.filter((f): f is string => typeof f === 'string').slice(0, SKILL_FILES_MAX)
    : undefined
  return {
    source,
    ref,
    ...(text('version') ? { version: text('version') } : {}),
    ...(text('description') ? { description: text('description') } : {}),
    ...(files && files.length > 0 ? { files } : {}),
    ...(text('installedAt') ? { installedAt: text('installedAt') } : {}),
    ...(text('githubRepo') ? { githubRepo: text('githubRepo') } : {}),
    ...(text('githubRef') ? { githubRef: text('githubRef') } : {}),
    ...(text('subdir') ? { subdir: text('subdir') } : {}),
    ...(text('clawhubRef') ? { clawhubRef: text('clawhubRef') } : {}),
    ...(text('clawhubVersion') ? { clawhubVersion: text('clawhubVersion') } : {}),
    ...(text('clawhubUrl') ? { clawhubUrl: text('clawhubUrl') } : {}),
  }
}

/** Coerce one stored entry into a server, or reject it. */
export function parsePluginServer(raw: unknown): PluginServer | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  if (!TRANSPORTS.includes(r.transport as PluginTransport)) return null

  const transport = r.transport as PluginTransport
  if (transport === 'file') {
    // A book without provenance cannot be listed meaningfully or refreshed; drop
    // it rather than showing a row that explains nothing.
    const skill = parseSkillBookMeta(r.skill)
    if (!skill) return null
    return {
      id: r.id,
      name: typeof r.name === 'string' && r.name ? r.name : r.id,
      transport,
      origin: ORIGINS.includes(r.origin as PluginOrigin) ? (r.origin as PluginOrigin) : 'skill',
      ...(r.autoLoad === true ? { autoLoad: true } : {}),
      ...(r.enabled === false ? { enabled: false } : {}),
      skill,
    }
  }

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
  /** Ids the user switched OFF, kept apart from the declarations they were about. */
  private readonly disabled = new Set<string>()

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
    const file = parsed as { servers?: unknown; disabled?: unknown }
    if (Array.isArray(file.disabled)) {
      for (const id of file.disabled) if (typeof id === 'string' && id) this.disabled.add(id)
    }
    const list = file.servers
    if (!Array.isArray(list)) return
    for (const raw of list) {
      const s = parsePluginServer(raw)
      if (!s) continue // one bad entry costs only itself
      // A file written before the split kept the flag on the declaration. Move it
      // to where it now lives, so an existing /plugins switch keeps working.
      if (s.enabled === false) this.disabled.add(s.id)
      this.servers.set(s.id, s)
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(
        this.path,
        JSON.stringify(
          {
            servers: [...this.servers.values()].map(({ enabled: _e, ...decl }) => decl),
            disabled: [...this.disabled],
          },
          null,
          2,
        ),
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

  /** The ids the user switched off. Survives the removal of their declarations. */
  disabledIds(): string[] {
    return [...this.disabled]
  }

  /**
   * Add or replace one server by id.
   *
   * The `enabled` flag on the argument is the hub's in-memory way of saying "the
   * user switched this off", and it is ROUTED rather than stored: onto the
   * decision set when false, off it when the server comes back on. That keeps one
   * home for the decision instead of two that could disagree — and it is why a
   * declaration is never written with the flag.
   */
  upsert(server: PluginServer): void {
    const { enabled, ...declaration } = server
    this.servers.set(server.id, declaration)
    if (enabled === false) this.disabled.add(server.id)
    else this.disabled.delete(server.id)
    this.persist()
  }

  /**
   * Ensure a declaration exists WITHOUT changing the off-decision.
   *
   * `upsert` routes `enabled` and treats an absent flag as "on", so using it to
   * re-assert a program-provided book on every boot would silently re-enable one
   * the user parked. Identical declarations are skipped so boot does not rewrite
   * `plugins.json` for nothing.
   */
  ensureDeclaration(server: PluginServer): boolean {
    const { enabled: _ignored, ...declaration } = server
    const current = this.servers.get(server.id)
    if (current && JSON.stringify(current) === JSON.stringify(declaration)) return false
    this.servers.set(server.id, declaration)
    this.persist()
    return true
  }

  /**
   * Remove one server's declaration; true when it was there.
   *
   * The off-decision is NOT removed with it. This is the path a plugin's own
   * server takes on every unload, and dropping the decision here is exactly the
   * bug the split exists to prevent: the plugin re-declares next boot and the
   * switch would silently be on again.
   */
  remove(id: string): boolean {
    const had = this.servers.delete(id)
    if (had) this.persist()
    return had
  }
}
