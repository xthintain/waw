/**
 * The host side of the module handle: turns a registry plus a set of named
 * chains into the small surface a plugin is given.
 *
 * WHY THIS IS A SEPARATE FILE FROM THE HANDLE'S TYPE
 *
 * The type (`plugin/module-handle.ts`) is what a plugin compiles against; this is
 * what the host actually runs. Keeping them apart is the same rule as
 * `ExternToolGate`: the plugin layer declares the shape it needs, and the host
 * satisfies it without either importing the other's internals.
 *
 * REFUSALS ARE REMEMBERED, NOT JUST RETURNED
 *
 * A plugin that asks for a pipeline this build does not have, or an anchor that
 * is not there, gets `{ ok: false, reason }` — and the host keeps that refusal.
 * Returning it alone would let a plugin whose insert silently failed look
 * identical to one that worked, which is the failure mode worth designing out:
 * the plugin author sees their panel, assumes they are in the pipeline, and
 * cannot tell why nothing changed.
 */
import type { Chain } from '../core/chain.js'
import type { ModuleRegistry } from '../core/registry.js'
import type { ChainStage, ModuleHandle, StageSpec } from './module-handle.js'

/** One refusal, kept so it can be shown rather than lost. */
export interface StageRefusal {
  plugin: string
  pipeline: string
  stageId: string
  reason: string
}

export interface ModuleHandleDeps {
  registry: ModuleRegistry
  /**
   * The named pipelines a plugin may insert into.
   *
   * Typed `AnyChain` rather than a generic parameter because a host holds chains
   * of DIFFERENT types at once — one turns `LlmStreamItem` into `StreamBlock`,
   * another might transform tool results. `never` was tried first and is wrong:
   * it makes every chain unassignable to the bag, so every caller needs a cast,
   * and a cast at the boundary is exactly where a wrong stage would slip through
   * unnoticed. `AnyChain` states the truth — this bag does not know the element
   * types, and the stage crossing it is untyped on purpose.
   */
  chains: () => Record<string, AnyChain | undefined>
  /** Called when an insert is refused, so the host can surface it. */
  onRefusal?: (refusal: StageRefusal) => void
}

/**
 * A chain whose element types are not known here — the shape the host's bag has.
 *
 * The alternative (`Chain<never, never>`) does not work: `Stage<I, O>` is
 * contravariant in `I`, so a `Chain<string, string>` is not a
 * `Chain<never, never>`, and every assignment would need a cast that could hide
 * a genuine mismatch.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyChain = Chain<any, any>

/**
 * What one plugin installed, so it can be taken out again.
 *
 * Tracked per plugin because unloading must remove exactly what that plugin
 * added — without this, a plugin that inserted two stages would leave one behind
 * on unload, and the chain would accumulate orphans across reloads.
 */
type Installed = Array<{ pipeline: string; stageId: string }>

export class PluginModuleBridge {
  private readonly byPlugin = new Map<string, Installed>()
  private readonly refusals: StageRefusal[] = []

  constructor(private readonly deps: ModuleHandleDeps) {}

  /** The handle handed to the plugin named `plugin`. */
  handle(plugin: string): ModuleHandle {
    return {
      modules: () =>
        this.deps.registry.list().map((m) => ({
          id: m.id,
          required: m.required,
          enabled: m.enabled,
          summary: m.summary,
        })),

      isEnabled: (id) => this.deps.registry.isEnabled(id),

      insertStage: (pipeline, spec) => this.insert(plugin, pipeline, spec),

      removeStage: (pipeline, id) => this.remove(plugin, pipeline, id),

      stages: (pipeline) => {
        const chain = this.deps.chains()[pipeline]
        return chain ? chain.ids() : []
      },
    }
  }

  /** Everything a plugin installed, so unloading can undo exactly that. */
  installedBy(plugin: string): Installed {
    return [...(this.byPlugin.get(plugin) ?? [])]
  }

  /**
   * Take out everything a plugin inserted.
   *
   * Called on unload rather than left to the plugin's own cleanup, because a
   * plugin that crashed before returning its teardown would otherwise keep its
   * stage in the chain forever — and a stage whose author is gone is worse than
   * no stage, since nothing can explain what it is doing there.
   */
  removeAllFor(plugin: string): number {
    const installed = this.byPlugin.get(plugin) ?? []
    let removed = 0
    for (const { pipeline, stageId } of installed) {
      const chain = this.deps.chains()[pipeline]
      if (chain?.remove(stageId)) removed += 1
    }
    this.byPlugin.delete(plugin)
    return removed
  }

  /** Refusals so far — for `/plugins`, so a failed insert is visible. */
  refusalLog(): StageRefusal[] {
    return [...this.refusals]
  }

  private refuse(plugin: string, pipeline: string, stageId: string, reason: string) {
    const refusal = { plugin, pipeline, stageId, reason }
    this.refusals.push(refusal)
    this.deps.onRefusal?.(refusal)
    return { ok: false as const, reason }
  }

  private insert(
    plugin: string,
    pipeline: string,
    spec: StageSpec,
  ): { ok: boolean; reason?: string } {
    const chain = this.deps.chains()[pipeline]
    // An unknown pipeline is refused LOUDLY rather than ignored: a plugin asking
    // for a chain this build does not have is either out of date or mistaken,
    // and both need saying.
    if (!chain) return this.refuse(plugin, pipeline, spec.id, `no such pipeline: ${pipeline}`)
    if (chain.has(spec.id))
      return this.refuse(plugin, pipeline, spec.id, `stage already present: ${spec.id}`)
    try {
      chain.insert({ id: spec.id, stage: spec.stage as ChainStage }, spec.at)
    } catch (err) {
      return this.refuse(
        plugin,
        pipeline,
        spec.id,
        err instanceof Error ? err.message : String(err),
      )
    }
    const installed = this.byPlugin.get(plugin) ?? []
    installed.push({ pipeline, stageId: spec.id })
    this.byPlugin.set(plugin, installed)
    return { ok: true }
  }

  private remove(plugin: string, pipeline: string, id: string): { ok: boolean; reason?: string } {
    const chain = this.deps.chains()[pipeline]
    if (!chain) return { ok: false, reason: `no such pipeline: ${pipeline}` }
    const owned = (this.byPlugin.get(plugin) ?? []).some(
      (i) => i.pipeline === pipeline && i.stageId === id,
    )
    // Only what this plugin put there. Removing another plugin's stage would let
    // one plugin silently unhook another — the same boundary the rest of the API
    // draws, and the reason ownership is tracked at all.
    if (!owned) return { ok: false, reason: `${id} was not inserted by ${plugin}` }
    chain.remove(id)
    this.byPlugin.set(
      plugin,
      (this.byPlugin.get(plugin) ?? []).filter(
        (i) => !(i.pipeline === pipeline && i.stageId === id),
      ),
    )
    return { ok: true }
  }
}
