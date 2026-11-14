/**
 * The `/tools` inventory — the session's capabilities, assembled from the LIVE
 * sources.
 *
 * It is DATA, not a fixture: the built-ins come from the tool registry the run
 * actually advertises, and the tool servers come from the ecosystem's hub. This
 * module knows how to PRESENT them (which group, which readiness pill) and
 * nothing about where they came from, so the UI layer keeps its one-way
 * dependency: `feed` reads the kernel, this shapes it, the component draws it.
 *
 * It used to be a hard-coded array naming plugins and tools this program does not
 * have, which made `/tools` contradict `/plugins` — the fiction even marked a
 * non-existent browser plugin as `loaded`.
 */
import type { ServerRow } from '../plugin/model.js'
import { effectiveUsage, hasGuidanceOverride } from '../agent/tool-guidance-store.js'

export type ToolKind = 'tool' | 'mcp' | 'skill'

/** One-glance readiness of a slot (matches the tools-board pills). */
export type ToolState = 'loaded' | 'idle' | 'running' | 'done' | 'error'

export interface ToolEntry {
  kind: ToolKind
  name: string
  desc: string
  state: ToolState
  /**
   * The tool's own "when to use it" note, exactly as the run wires it.
   * `desc` is only what the tool is; the guidance is what the model needs in
   * order to pick it, and the settings screen audits both separately.
   */
  usage?: string
  /**
   * The definition's own note, present only when `usage` above is the user's
   * edit — that is what "restore" puts back.
   */
  usageDefault?: string
  /** True when the note above comes from `<configDir>/tool-guidance.json`. */
  overridden?: boolean
  /** `builtin` / `plugin` / `mcp` / `skill`; absent means the definition did not say. */
  source?: string
}

/** What the inventory is built from: the registry's tools and the hub's servers. */
export interface InventorySources {
  /**
   * The tools the run advertises — `ToolRegistry.list()`. Registered IS loaded:
   * the model has been given the schema, so the tool is callable right now.
   */
  tools: readonly {
    name: string
    description?: string
    /** The definition's usage note; absent means this tool has none. */
    usage?: string
    source?: string
  }[]
  /** The ecosystem's servers, exactly as the registry draws them. */
  servers: readonly ServerRow[]
}

/** Build the `/tools` rows from what the session really has. */
export function buildToolInventory({ tools, servers }: InventorySources): ToolEntry[] {
  const entries: ToolEntry[] = tools.map((t) => {
    const usage = effectiveUsage(t.name, t.usage, t.source)
    // An override on an external name is inert (the store ignores it too), so
    // the row must not claim to be customized either.
    const overridden = hasGuidanceOverride(t.name) && (!t.source || t.source === 'builtin')
    return {
      // A registry entry that declares itself a skill keeps its own group; every
      // other registered tool is a built-in.
      kind: t.source === 'skill' ? 'skill' : 'tool',
      name: t.name,
      desc: t.description ?? '',
      state: 'loaded',
      ...(usage ? { usage } : {}),
      ...(overridden ? { usageDefault: t.usage?.trim() ?? '', overridden: true } : {}),
      ...(t.source ? { source: t.source } : {}),
    }
  })
  for (const s of servers) {
    // A skill book is a document, not a tool server: it belongs in the `skill`
    // group it was always meant for, and its "readiness" is availability.
    const kind: ToolKind = s.kind === 'skill' ? 'skill' : 'mcp'
    entries.push({ kind, name: s.name, desc: serverDesc(s), state: serverState(s) })
  }
  return entries
}

/**
 * A server's pill. A switched-off server is PARKED, never broken: the registry
 * draws the same distinction, and the two need opposite responses from the user.
 */
function serverState(s: ServerRow): ToolState {
  if (!s.enabled) return 'idle'
  if (s.state === 'active') return 'loaded'
  if (s.state === 'error') return 'error'
  if (s.state === 'done') return 'done'
  return 'idle'
}

/** How a server reads at a glance: its wire, what it offers, and how it got here. */
function serverDesc(s: ServerRow): string {
  if (s.kind === 'skill') {
    const parts = ['skill book']
    if (!s.enabled) parts.push('off')
    else if (typeof s.files === 'number') parts.push(`${s.files} files`)
    if (s.source) parts.push(s.source)
    return parts.join(' · ')
  }
  const parts = [s.transport]
  if (!s.enabled) parts.push('off')
  else if (s.toolCount > 0) parts.push(`${s.toolCount} tools`)
  // The REASON, not just the pill: this screen lists the whole ecosystem, and
  // `[error]` alone sends the reader to another screen to find out what broke.
  if (s.error) parts.push(s.error)
  if (s.origin === 'config') parts.push('config')
  return parts.join(' · ')
}

/** Filter the inventory by name or description (substring). */
export function filterTools(items: readonly ToolEntry[], query: string): ToolEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  return items.filter((t) => t.name.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q))
}
