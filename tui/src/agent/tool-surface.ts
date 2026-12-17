// agent/tool-surface.ts — the advertise surface for one agent run.
//
// Two catalogues feed it. EXTERNAL tools (from the plugin hub) are advertised
// only once `tool::load` has admitted them. REGISTERED tools are normally always
// advertised — but a caller may hand in a disclosure policy that marks some of
// them on-demand: those behave exactly like external tools (hidden until
// admitted, refused if called early) while keeping their in-process handler and
// full ToolContext. That is how the desktop packs (spec, workflow, memory, …)
// leave `tools[]` without losing a capability.
//
// The plugin side arrives as a structural interface, so this file never imports
// the plugin ecosystem — the built-in layer must not depend on it.
import type { ToolRegistry } from './tool-registry.js'
import { toolDescription } from './tool-guidance.js'
import { withCallDescription } from './tool-note.js'
import { resolveToolName } from './tool-name-match.js'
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

/**
 * Which registered tools are on-demand for this surface (desktop packs).
 *
 * Structural and name-based, deliberately: the policy lives with the tool set
 * that owns it, and the kernel only asks the question. A surface without a
 * disclosure keeps the historical rule — every registered tool is advertised.
 */
export interface ToolDisclosure {
  isOnDemand(name: string): boolean
}

/** One on-demand hit, in the brief shape `tool::search` already returns. */
export interface OnDemandBrief {
  name: string
  brief: string
}

export class RunToolSurface {
  private readonly advertised = new Set<string>()
  private readonly disabled = new Set<string>()
  /**
   * Tools that exist only in THIS run's surface.
   *
   * A workflow node may grant a dispatched child a capability the conversation
   * never sees (`agent::dispatch` for DynamicAgents). Registering it in the
   * shared registry would advertise it to every session and every concurrent
   * run; keeping it on the surface instance means it disappears with the run.
   */
  private readonly locals = new Map<string, ToolDefinition>()

  constructor(
    private readonly registry: ToolRegistry,
    private readonly extern?: ExternSurface,
    private readonly gate?: ToolGate,
    private readonly disclosure?: ToolDisclosure,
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

  /**
   * Offer a tool bound to this run alone.
   *
   * It bypasses the on-demand disclosure policy on purpose: this is a capability
   * the run was explicitly handed, not a pack waiting for `tool::load`. It still
   * honours `disable`, so a child's deny list can take it away.
   */
  addLocal(def: ToolDefinition): void {
    this.locals.set(def.name, def)
  }

  isAdvertised(name: string): boolean {
    if (this.disabled.has(name)) return false
    if (this.advertised.has(name)) return true
    return this.extern?.isLoaded(name) === true
  }

  /**
   * Is this a registered tool that still needs `tool::load`?
   *
   * The executor asks this BEFORE running a name resolved through the registry:
   * without that check the model could guess an on-demand name and call it,
   * which would make search/load pure ceremony.
   */
  isOnDemandUnloaded(name: string): boolean {
    if (!this.isBuiltinOnDemand(name)) return false
    if (this.advertised.has(name)) return false
    // A disabled or module-gated tool has its own, more precise refusal.
    if (this.disabled.has(name)) return false
    if (this.gate && !this.gate.offers(name)) return false
    return true
  }

  /**
   * The policy is about BUILT-IN packs. A dynamically registered tool
   * (`source: 'plugin'`, e.g. `shell::register`) keeps its own rule: it is in
   * the wire list only once its registration advertised it, and it is not a
   * pack to be discovered by search.
   */
  private isBuiltinOnDemand(name: string): boolean {
    if (!this.disclosure?.isOnDemand(name)) return false
    const definition = this.registry.get(name)?.definition
    return definition !== undefined && definition.source !== 'plugin'
  }

  /** What this conversation has admitted so far (nested runs inherit it). */
  admittedNames(): string[] {
    return [...this.advertised]
  }

  /**
   * Does this name belong to the in-process catalogue?
   *
   * `tool::load` uses it to decide which catalogue a requested name goes to.
   * Loose spellings resolve here exactly as they do at call time, so the wire
   * form (`cmd-plan-create`) and the registered form land on the same side.
   */
  hasRegistered(name: string): boolean {
    if (!this.disclosure) return false
    const resolved = resolveToolName(
      name,
      this.registry.list().map((d) => d.name),
      (n) => this.registry.get(n),
    )
    return resolved !== undefined
  }

  /**
   * The on-demand half of `tool::search`: briefs only, never schemas, and only
   * for tools the gate would actually offer. Already-loaded names are omitted —
   * the model can see those in `tools[]`.
   */
  onDemandBriefs(q: string, limit = 20): OnDemandBrief[] {
    const needle = q.trim().toLowerCase()
    if (!this.disclosure) return []
    const out: OnDemandBrief[] = []
    for (const d of this.registry.list()) {
      if (out.length >= limit) break
      if (!this.isBuiltinOnDemand(d.name)) continue
      if (this.advertised.has(d.name) || this.disabled.has(d.name)) continue
      if (this.gate && !this.gate.offers(d.name)) continue
      if (
        needle &&
        !d.name.toLowerCase().includes(needle) &&
        !d.description?.toLowerCase().includes(needle)
      ) {
        continue
      }
      out.push({ name: d.name, brief: briefOf(d) })
    }
    return out
  }

  /**
   * The on-demand half of `tool::load`: return full definitions AND admit them
   * to this conversation. A loose spelling is resolved the same way the executor
   * resolves a call, so a wire-rewritten name still loads.
   */
  onDemandDefinitions(names: string[]): {
    loaded: ToolDefinition[]
    skipped: Array<{ name: string; reason: string }>
  } {
    const loaded: ToolDefinition[] = []
    const skipped: Array<{ name: string; reason: string }> = []
    if (!this.disclosure) return { loaded, skipped }

    const registered = this.registry.list()
    const allNames = registered.map((d) => d.name)
    for (const requested of [...new Set(names.map((n) => n.trim()).filter(Boolean))]) {
      const resolved = resolveToolName(requested, allNames, (n) => this.registry.get(n))
      const name = resolved?.name ?? requested
      const definition = resolved?.tool.definition
      if (!definition) {
        skipped.push({ name: requested, reason: `not found: no built-in tool "${requested}"` })
        continue
      }
      // The gate first: a core tool whose module is switched off is not
      // "already available" — telling the model that would hide the real reason
      // it cannot be called.
      if (this.gate && !this.gate.offers(name)) {
        skipped.push({ name, reason: 'module is switched off' })
        continue
      }
      if (!this.disclosure.isOnDemand(name)) {
        skipped.push({ name, reason: 'already available: 常驻工具无需加载' })
        continue
      }
      this.advertised.add(name)
      loaded.push(definition)
    }
    return { loaded, skipped }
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
      // An on-demand built-in waits for tool::load, exactly like an external
      // one. Dynamic tools keep the `source === 'plugin'` rule below.
      if (this.isBuiltinOnDemand(d.name) && !this.advertised.has(d.name)) continue
      if (d.source === 'plugin' && !this.advertised.has(d.name)) continue
      out.push(toWire(d))
      seen.add(d.name)
    }
    for (const d of this.locals.values()) {
      if (this.disabled.has(d.name) || seen.has(d.name)) continue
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
    const local = this.locals.get(name)
    if (local) return local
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

/** One-line description, bounded like the plugin hub's briefs. */
function briefOf(d: ToolDefinition): string {
  const one = (d.description ?? '').replace(/\s+/g, ' ').trim()
  if (!one) return '(no description)'
  return one.length > 60 ? `${one.slice(0, 59)}…` : one
}

/** One registry definition as the provider's wire shape. */
function toWire(d: ToolDefinition): OpenAiTool {
  return {
    type: 'function',
    function: {
      name: d.name,
      description: toolDescription(d),
      parameters: withCallDescription(d.inputSchema),
    },
  }
}
