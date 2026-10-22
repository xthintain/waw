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
import { withCallDescription } from './tool-note.js'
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

/**
 * Whether a built-in tool may be OFFERED at all, asked at advertise time.
 *
 * Structural, like every other seam here: the surface declares the one question
 * it needs answered and never learns what a module is. A gate is needed at all
 * because the alternative — registering the shell tool conditionally in the
 * composition — cannot work, and the reason is worth recording since it looked
 * entirely correct:
 *
 *   the composition built the registry, then asked `modules.has('shell')` to
 *   decide whether to register the tool. But the module set arrives LATER, when
 *   `bootstrap` hands the manager's registry over — so at that moment the
 *   registry was still EMPTY, `has('shell')` was false, and the tool was
 *   therefore ALWAYS registered. A real terminal showed it plainly: `/modules`
 *   read `shell off` while `/tools` still listed `shell::exec`, 7 of 7.
 *
 * Asking here moves the decision to the moment of use, which is the rule the
 * connectors already follow — and it means a module switched off mid-session
 * stops being advertised on the very next turn rather than at the next boot.
 */
export interface ToolGate {
  /** May this built-in tool be offered? Asked per tool, per advertise. */
  offers(name: string): boolean
}

export class RunToolSurface {
  private readonly advertised = new Set<string>()
  private readonly disabled = new Set<string>()

  constructor(
    private readonly registry: ToolRegistry,
    private readonly extern?: ExternSurface,
    private readonly gate?: ToolGate,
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
    if (this.disabled.has(name)) return true
    // The gate is asked at the moment of USE, not only when advertising.
    // Asking it only in `toOpenAiTools()` hid a switched-off tool from the model
    // while still letting a call through — the executor consults `isDisabled`,
    // so a model that called the name anyway (resumed history, a plugin, a
    // hand-built request) ran the command with the module reported as off.
    return this.gate !== undefined && !this.gate.offers(name)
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
      // A module that is OFF is not offered. The gate is asked HERE, per
      // advertise, so a switch flipped mid-session lands on the next turn.
      if (this.gate && !this.gate.offers(d.name)) continue
      if (d.source === 'plugin' && !this.advertised.has(d.name)) continue
      out.push(toWire(d))
      seen.add(d.name)
    }
    for (const t of this.extern?.listLoaded() ?? []) {
      if (seen.has(t.name) || this.disabled.has(t.name)) continue
      out.push({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: withCallDescription(t.inputSchema),
        },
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
    function: {
      name: d.name,
      description: d.description,
      parameters: withCallDescription(d.inputSchema),
    },
  }
}
