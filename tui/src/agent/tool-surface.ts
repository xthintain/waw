// agent/tool-surface.ts — the advertise surface for one agent run.
//
// Two catalogues feed it. Built-ins are always advertised: they cannot fail to
// be available, and gating them would only add a step that never refuses.
// External tools (from the plugin hub) are advertised ONLY once `tool::load` has
// admitted them, which is what makes the search/load split a real context budget
// rather than ceremony.
//
// The plugin side arrives as a structural interface, so this file never imports
// the plugin ecosystem — the built-in layer must not depend on it.
import type { ToolRegistry } from './tool-registry.js'
import type { OpenAiTool, ToolDefinition } from './types.js'

/**
 * The shape of one external tool as this file needs it. Declared HERE rather than
 * imported from the plugin ecosystem: the built-in layer must not depend on the
 * plugin module, and a structural view is the smallest thing that keeps it that
 * way. The hub's richer `ExternTool` satisfies this without knowing about it.
 */
export interface ExternToolView {
  name: string
  description?: string
  inputSchema: ToolDefinition['inputSchema']
  serverId: string
  serverName: string
}

/**
 * What the surface needs from the plugin hub: which external tools are loaded,
 * and their definitions. Structural, so a built-in-only session passes nothing.
 */
export interface ExternSurface {
  isLoaded(name: string): boolean
  listLoaded(): ExternToolView[]
}

export class RunToolSurface {
  private readonly advertised = new Set<string>()
  private readonly disabled = new Set<string>()

  constructor(
    private readonly registry: ToolRegistry,
    private readonly extern?: ExternSurface,
  ) {}

  /** Legacy surface-level advertise; the plugin hub owns admission of external tools. */
  advertise(names: string[]): string[] {
    const out: string[] = []
    for (const name of names) {
      if (!this.advertised.has(name)) {
        this.advertised.add(name)
        out.push(name)
      }
    }
    return out
  }

  isAdvertised(name: string): boolean {
    if (this.disabled.has(name)) return false
    if (this.advertised.has(name)) return true
    return this.extern?.isLoaded(name) === true
  }

  isDisabled(name: string): boolean {
    return this.disabled.has(name)
  }

  disable(name: string): void {
    this.disabled.add(name)
  }

  enable(names: string[]): string[] {
    const out: string[] = []
    for (const n of names) {
      if (this.disabled.delete(n)) out.push(n)
    }
    return out
  }

  enableAll(): string[] {
    const out = [...this.disabled]
    this.disabled.clear()
    return out
  }

  statusSnapshot(): {
    disabled: string[]
    advertised: string[]
    builtins: string[]
    externa: string[]
  } {
    const builtins = this.registry.list().filter((d) => d.source !== 'plugin')
    return {
      disabled: [...this.disabled].sort(),
      advertised: [...this.advertised].sort(),
      builtins: builtins.map((d) => d.name).sort(),
      // Which external tools are live in THIS run — `/tools` reports them.
      externa: (this.extern?.listLoaded() ?? [])
        .map((t) => t.name)
        .filter((n) => !this.disabled.has(n))
        .sort(),
    }
  }

  /**
   * What the model may call. Built-ins always; external tools only when loaded.
   *
   * Names are de-duplicated: a provider rejects a request whose `tools[]` repeats
   * a function name, so a name that somehow appears in both catalogues is emitted
   * once (the built-in wins — it is the one that always works).
   */
  toOpenAiTools(): OpenAiTool[] {
    const out: OpenAiTool[] = []
    const seen = new Set<string>()
    for (const d of this.registry.list()) {
      if (this.disabled.has(d.name)) continue
      if (d.source === 'plugin' && !this.advertised.has(d.name)) continue
      out.push(toWire(d))
      seen.add(d.name)
    }
    for (const t of this.extern?.listLoaded() ?? []) {
      if (seen.has(t.name) || this.disabled.has(t.name)) continue
      out.push({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })
      seen.add(t.name)
    }
    return out
  }

  detailFor(name: string): ToolDefinition | null {
    const builtin = this.registry.get(name)?.definition
    if (builtin) return builtin
    const ext = this.extern?.listLoaded().find((t) => t.name === name)
    return ext ? (ext as unknown as ToolDefinition) : null
  }

  searchBriefs(q: string, limit = 10): Array<{ name: string; description?: string }> {
    const needle = q.trim().toLowerCase()
    const all = this.registry.list()
    const filtered = needle
      ? all.filter(
          (d) =>
            d.name.toLowerCase().includes(needle) || d.description?.toLowerCase().includes(needle),
        )
      : all
    return filtered.slice(0, limit).map((d) => ({ name: d.name, description: d.description }))
  }
}

/** One registry definition as the provider's wire shape. */
function toWire(d: ToolDefinition): OpenAiTool {
  return {
    type: 'function',
    function: { name: d.name, description: d.description, parameters: d.inputSchema },
  }
}
